const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const MAX_PLUGIN_BYTES = 5 * 1024 * 1024;
const DAILY_UPLOAD_LIMIT = 3;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

// Module-scope caches keep subrequests and CPU well under Workers free-plan limits.
let jwksCache = { keysByKid: new Map(), expiresAt: 0, fetchedAt: 0 };
let serviceTokenCache = { token: "", expiresAt: 0 };

function base64UrlToBytes(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64Url(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeJsonPart(part) {
  const text = new TextDecoder().decode(base64UrlToBytes(part));
  return JSON.parse(text);
}

function parseMaxAge(cacheControl) {
  const match = /max-age=(\d+)/i.exec(cacheControl || "");
  const seconds = match ? Number(match[1]) : 3600;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 3600;
}

async function loadJwks(fetcher, force) {
  const now = Date.now();
  if (!force && jwksCache.keysByKid.size > 0 && now < jwksCache.expiresAt) {
    return jwksCache.keysByKid;
  }
  if (force && now - jwksCache.fetchedAt < 60000 && jwksCache.keysByKid.size > 0) {
    return jwksCache.keysByKid;
  }

  const res = await fetcher(JWKS_URL);
  if (!res.ok) {
    throw new HttpError(502, "Failed to fetch Firebase signing keys.");
  }
  const data = await res.json();
  const keys = Array.isArray(data && data.keys) ? data.keys : [];
  const map = new Map();
  for (const jwk of keys) {
    if (!jwk || !jwk.kid) continue;
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    map.set(jwk.kid, cryptoKey);
  }
  if (map.size === 0) {
    throw new HttpError(502, "Firebase signing key set is empty.");
  }
  const maxAge = parseMaxAge(res.headers.get("cache-control"));
  jwksCache = {
    keysByKid: map,
    fetchedAt: now,
    expiresAt: now + maxAge * 1000
  };
  return map;
}

async function verifyFirebaseIdToken(token, projectId, fetcher) {
  if (!token) {
    throw new HttpError(401, "Sign in required. Anonymous uploads are retired.");
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new HttpError(401, "Invalid authentication token.");
  }

  let header;
  let payload;
  try {
    header = decodeJsonPart(parts[0]);
    payload = decodeJsonPart(parts[1]);
  } catch {
    throw new HttpError(401, "Malformed authentication token.");
  }

  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new HttpError(401, "Unsupported authentication token header.");
  }

  let keys = await loadJwks(fetcher, false);
  let key = keys.get(header.kid);
  if (!key) {
    keys = await loadJwks(fetcher, true);
    key = keys.get(header.kid);
  }
  if (!key) {
    throw new HttpError(401, "Unknown token signing key.");
  }

  const signingInput = new TextEncoder().encode(parts[0] + "." + parts[1]);
  const signature = base64UrlToBytes(parts[2]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signingInput);
  if (!valid) {
    throw new HttpError(401, "Invalid token signature.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIss = "https://securetoken.google.com/" + projectId;
  if (payload.aud !== projectId) {
    throw new HttpError(401, "Token audience mismatch.");
  }
  if (payload.iss !== expectedIss) {
    throw new HttpError(401, "Token issuer mismatch.");
  }
  if (typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 128) {
    throw new HttpError(401, "Token subject missing.");
  }
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new HttpError(401, "Session expired. Sign in again and retry.");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 300) {
    throw new HttpError(401, "Token issued-at claim is invalid.");
  }
  if (typeof payload.auth_time === "number" && payload.auth_time > nowSec + 300) {
    throw new HttpError(401, "Token auth_time claim is invalid.");
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === "string" ? payload.email : "",
    name: typeof payload.name === "string" ? payload.name : ""
  };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function pemToArrayBuffer(pem) {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getServiceAccessToken(saJson, fetcher) {
  const now = Date.now();
  if (serviceTokenCache.token && now < serviceTokenCache.expiresAt) {
    return serviceTokenCache.token;
  }
  const sa = typeof saJson === "string" ? JSON.parse(saJson) : saJson;
  if (!sa || !sa.client_email || !sa.private_key) {
    throw new Error("Invalid FIREBASE_SERVICE_ACCOUNT configuration.");
  }

  const nowSec = Math.floor(now / 1000);
  const enc = new TextEncoder();
  const header = bytesToBase64Url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claim = bytesToBase64Url(enc.encode(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: GOOGLE_TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600
  })));
  const signingInput = header + "." + claim;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(signingInput)));
  const assertion = signingInput + "." + bytesToBase64Url(sig);

  const res = await fetcher(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + encodeURIComponent(assertion)
  });
  if (!res.ok) {
    throw new HttpError(502, "Failed to authenticate Firestore service request.");
  }
  const data = await res.json();
  serviceTokenCache = {
    token: data.access_token,
    expiresAt: now + Math.max(60, (data.expires_in || 3600) - 120) * 1000
  };
  return serviceTokenCache.token;
}

function firestoreDocUrl(projectId, docPath) {
  return "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) + "/databases/(default)/documents/" + docPath;
}

function fromFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("nullValue" in val) return null;
  if ("timestampValue" in val) return val.timestampValue;
  if ("arrayValue" in val) {
    const arr = val.arrayValue && Array.isArray(val.arrayValue.values) ? val.arrayValue.values : [];
    return arr.map(fromFirestoreValue);
  }
  if ("mapValue" in val) {
    const fields = (val.mapValue && val.mapValue.fields) || {};
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function decodeFirestoreDoc(doc) {
  const out = {};
  const fields = (doc && doc.fields) || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

async function firestoreGet(projectId, docPath, authToken, fetcher) {
  const res = await fetcher(firestoreDocUrl(projectId, docPath), {
    headers: { Authorization: "Bearer " + authToken }
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new HttpError(502, "Could not read Firestore document " + docPath + ".");
  }
  return decodeFirestoreDoc(await res.json());
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function encodeFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

async function commitUploadFirestore(env, user, payload, fileRepoPath, usedToday, today, fetcher) {
  const saToken = await getServiceAccessToken(env.FIREBASE_SERVICE_ACCOUNT, fetcher);
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const basePath = "projects/" + projectId + "/databases/(default)/documents";
  const nextCount = usedToday + 1;

  const writes = [
    {
      update: {
        name: basePath + "/pendingUploads/" + user.uid,
        fields: encodeFields({
          pluginId: payload.pluginId,
          type: payload.type,
          at: null
        })
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: "at", setToServerValue: "REQUEST_TIME" }]
    },
    {
      update: {
        name: basePath + "/users/" + user.uid,
        fields: encodeFields({
          uploadCountToday: nextCount,
          lastUploadDay: today
        })
      },
      updateMask: { fieldPaths: ["uploadCountToday", "lastUploadDay"] }
    },
    {
      update: {
        name: basePath + "/auditLogs/" + crypto.randomUUID(),
        fields: encodeFields({
          actorUid: user.uid,
          actorName: user.name || user.email || "Keyflaw creator",
          action: "upload",
          targetType: payload.mode === "version" ? "version" : "plugin",
          targetId: payload.pluginId,
          details: (payload.mode === "version" ? "Submitted version v" : "Submitted v") + payload.version,
          at: null
        })
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: "at", setToServerValue: "REQUEST_TIME" }]
    }
  ];

  if (payload.mode === "version") {
    const versionDocId = ("v-" + payload.version + "-" + payload.versionCode)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .slice(0, 64);
    writes.push({
      update: {
        name: basePath + "/plugins/" + payload.pluginId + "/versions/" + versionDocId,
        fields: encodeFields({
          version: payload.version,
          versionCode: payload.versionCode,
          changelog: String(payload.changelog || "").slice(0, 2000),
          fileRepoPath: fileRepoPath,
          status: "pending"
        })
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: "submittedAt", setToServerValue: "REQUEST_TIME" }]
    });
  } else {
    const tags = Array.isArray(payload.tags) ? payload.tags.slice(0, 10).map(String) : [];
    const effects = Array.isArray(payload.effects) ? payload.effects.slice(0, 100).map(String) : [];
    writes.push({
      update: {
        name: basePath + "/plugins/" + payload.pluginId,
        fields: encodeFields({
          type: payload.type,
          name: String(payload.name || payload.pluginId).slice(0, 100),
          author: String(payload.author || user.name || "Keyflaw creator").slice(0, 80),
          description: String(payload.description || "").slice(0, 2000),
          tags: tags,
          screenshotURL: String(payload.screenshotURL || "").slice(0, 500),
          version: payload.version,
          versionCode: Number(payload.versionCode) || 1,
          effects: effects,
          paramsPreview: String(payload.paramsPreview || "").slice(0, 1000),
          status: "pending",
          rejectReason: "",
          uploaderUid: user.uid,
          uploaderName: String(user.name || user.email || "Keyflaw creator").slice(0, 80),
          fileRepoPath: fileRepoPath,
          fileSize: Number(payload.fileSize) || 0,
          downloadCount: 0,
          featured: false,
          ratingAvg: 0,
          ratingCount: 0,
          reviewedAt: null
        })
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: "submittedAt", setToServerValue: "REQUEST_TIME" }]
    });
  }

  const commitUrl = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) + "/databases/(default)/documents:commit";
  const res = await fetcher(commitUrl, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + saToken,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ writes })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new HttpError(502, "Failed to record submission in Firestore: " + (errText || res.status));
  }
}

function githubHeaders(token) {
  return {
    Authorization: "Bearer " + token,
    Accept: "application/vnd.github+json",
    "User-Agent": "keyflaw-store-worker",
    "X-GitHub-Api-Version": "2022-11-28"
  };
}

async function commitFileToGitHub(env, repoPath, bytes, message, fetcher) {
  if (!env.GITHUB_TOKEN) {
    throw new HttpError(500, "Server configuration missing GITHUB_TOKEN.");
  }
  const owner = env.GITHUB_OWNER || "rynn-ui";
  const repo = env.GITHUB_REPO || "rynn-ui.github.io";
  const branch = env.GITHUB_BRANCH || "main";
  const encodedPath = repoPath.split("/").map(encodeURIComponent).join("/");
  const url = "https://api.github.com/repos/" + owner + "/" + repo + "/contents/" + encodedPath;

  const res = await fetcher(url, {
    method: "PUT",
    headers: {
      ...githubHeaders(env.GITHUB_TOKEN),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      message: message,
      content: bytesToBase64(bytes),
      branch: branch
    })
  });

  if (res.status === 422) {
    throw new HttpError(409, "This package version already exists in the repository.");
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new HttpError(502, errBody.message || "GitHub commit failed (HTTP " + res.status + ").");
  }
  const data = await res.json();
  return data && data.content ? data.content.sha : "";
}

async function upsertFileToGitHub(env, repoPath, bytes, message, fetcher) {
  if (!env.GITHUB_TOKEN) {
    throw new HttpError(500, "Server configuration missing GITHUB_TOKEN.");
  }
  const owner = env.GITHUB_OWNER || "rynn-ui";
  const repo = env.GITHUB_REPO || "rynn-ui.github.io";
  const branch = env.GITHUB_BRANCH || "main";
  const encodedPath = repoPath.split("/").map(encodeURIComponent).join("/");
  const url = "https://api.github.com/repos/" + owner + "/" + repo + "/contents/" + encodedPath;

  let sha;
  const headRes = await fetcher(url + "?ref=" + encodeURIComponent(branch), {
    headers: githubHeaders(env.GITHUB_TOKEN)
  });
  if (headRes.ok) {
    const info = await headRes.json().catch(() => null);
    sha = info && info.sha;
  }

  const res = await fetcher(url, {
    method: "PUT",
    headers: {
      ...githubHeaders(env.GITHUB_TOKEN),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      message: message,
      content: bytesToBase64(bytes),
      branch: branch,
      ...(sha ? { sha } : {})
    })
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new HttpError(502, errBody.message || "GitHub asset upload failed (HTTP " + res.status + ").");
  }
  return {
    path: repoPath,
    url: "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" + branch + "/" + encodedPath
  };
}

async function deleteFileFromGitHub(env, repoPath, message, fetcher) {
  if (!env.GITHUB_TOKEN) {
    throw new HttpError(500, "Server configuration missing GITHUB_TOKEN.");
  }
  const owner = env.GITHUB_OWNER || "rynn-ui";
  const repo = env.GITHUB_REPO || "rynn-ui.github.io";
  const branch = env.GITHUB_BRANCH || "main";
  const encodedPath = repoPath.split("/").map(encodeURIComponent).join("/");
  const url = "https://api.github.com/repos/" + owner + "/" + repo + "/contents/" + encodedPath;

  const headRes = await fetcher(url + "?ref=" + encodeURIComponent(branch), {
    headers: githubHeaders(env.GITHUB_TOKEN)
  });
  if (headRes.status === 404) {
    return { ok: true, deleted: false, alreadyMissing: true, path: repoPath };
  }
  if (!headRes.ok) {
    throw new HttpError(502, "Could not inspect repository file (HTTP " + headRes.status + ").");
  }
  const fileInfo = await headRes.json();
  const delRes = await fetcher(url, {
    method: "DELETE",
    headers: {
      ...githubHeaders(env.GITHUB_TOKEN),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      message: message || ("Remove plugin package: " + repoPath),
      sha: fileInfo.sha,
      branch: branch
    })
  });
  if (!delRes.ok) {
    const errBody = await delRes.json().catch(() => ({}));
    throw new HttpError(502, errBody.message || "GitHub file deletion failed (HTTP " + delRes.status + ").");
  }
  return { ok: true, deleted: true, path: repoPath };
}

async function createReleaseAndUploadApk(env, fields, payload, fetcher) {
  if (!env.GITHUB_TOKEN) {
    throw new HttpError(500, "Server configuration missing GITHUB_TOKEN.");
  }
  const owner = env.GITHUB_OWNER || "rynn-ui";
  const repo = env.GITHUB_REPO || "rynn-ui.github.io";
  const tag = String(fields.tag || "").trim();
  const name = String(fields.name || tag).trim();
  const body = String(fields.body || "").trim();
  const size = payload && typeof payload.size === "number" ? payload.size : 0;
  const fallbackName = payload && payload.name ? payload.name : (tag + ".apk");
  const assetName = String(fields.assetName || fallbackName).trim().replace(/[^a-zA-Z0-9._-]/g, "-");

  if (!tag || !SAFE_SEGMENT_RE.test(tag)) {
    throw new HttpError(400, "Invalid release tag.");
  }
  if (!assetName.toLowerCase().endsWith(".apk")) {
    throw new HttpError(400, "Release asset must be an .apk file.");
  }
  if (!payload || size <= 0) {
    throw new HttpError(400, "APK file is required.");
  }

  const releasesUrl = "https://api.github.com/repos/" + owner + "/" + repo + "/releases";
  let releaseRes = await fetcher(releasesUrl, {
    method: "POST",
    headers: {
      ...githubHeaders(env.GITHUB_TOKEN),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      tag_name: tag,
      name: name,
      body: body,
      draft: false,
      prerelease: false
    })
  });

  let release;
  if (releaseRes.status === 422) {
    const existingRes = await fetcher(releasesUrl + "/tags/" + encodeURIComponent(tag), {
      headers: githubHeaders(env.GITHUB_TOKEN)
    });
    if (!existingRes.ok) {
      throw new HttpError(502, "Release tag already exists and could not be loaded.");
    }
    release = await existingRes.json();
  } else if (!releaseRes.ok) {
    const errBody = await releaseRes.json().catch(() => ({}));
    throw new HttpError(502, errBody.message || "Failed to create GitHub Release.");
  } else {
    release = await releaseRes.json();
  }

  const uploadBase = String(release.upload_url || "").replace(/\{[^}]*\}/g, "");
  if (!uploadBase) {
    throw new HttpError(502, "GitHub Release response missing upload_url.");
  }
  const uploadUrl = uploadBase + "?name=" + encodeURIComponent(assetName);
  const uploadBody = typeof payload.stream === "function"
    ? payload.stream()
    : (payload.stream || await payload.arrayBuffer());
  const uploadRes = await fetcher(uploadUrl, {
    method: "POST",
    headers: {
      ...githubHeaders(env.GITHUB_TOKEN),
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": String(size)
    },
    body: uploadBody,
    duplex: "half"
  });

  if (!uploadRes.ok) {
    const errBody = await uploadRes.json().catch(() => ({}));
    throw new HttpError(502, errBody.message || "Failed to upload APK asset (HTTP " + uploadRes.status + ").");
  }
  const asset = await uploadRes.json();
  return {
    ok: true,
    releaseId: release.id,
    tag: release.tag_name,
    releaseUrl: release.html_url,
    assetUrl: asset.browser_download_url,
    assetName: asset.name,
    size: asset.size || size
  };
}

function bearerToken(request) {
  const auth = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1].trim() : "";
}

function corsHeaders(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "https://rynn-ui.github.io")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  let allowOrigin = allowed[0] || "https://rynn-ui.github.io";

  if (origin) {
    if (allowed.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
      allowOrigin = origin;
    }
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
}

function jsonResponse(status, body, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

async function requireAdmin(uid, idToken, env, fetcher) {
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const firestoreToken = env.FIREBASE_SERVICE_ACCOUNT
    ? await getServiceAccessToken(env.FIREBASE_SERVICE_ACCOUNT, fetcher)
    : idToken;
  const adminDoc = await firestoreGet(projectId, "admins/" + uid, firestoreToken, fetcher);
  if (!adminDoc) {
    throw new HttpError(403, "Admin access required.");
  }
}

async function handleUpload(request, env, fetcher) {
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const idToken = bearerToken(request);
  const user = await verifyFirebaseIdToken(idToken, projectId, fetcher);

  const form = await request.formData();
  const file = form.get("file");
  const type = String(form.get("type") || "").trim().toLowerCase();
  const pluginId = String(form.get("pluginId") || "").trim();
  const version = String(form.get("version") || "").trim();
  const mode = String(form.get("mode") || "new").trim();
  const rawMeta = form.get("metadata");

  if (type !== "kfpack" && type !== "kfplug") {
    throw new HttpError(400, "Package type must be kfpack or kfplug.");
  }
  if (!PLUGIN_ID_RE.test(pluginId)) {
    throw new HttpError(400, "Invalid pluginId format.");
  }
  if (!version || version.length > 40 || !SAFE_SEGMENT_RE.test(version)) {
    throw new HttpError(400, "Invalid version string.");
  }
  if (!file || typeof file.arrayBuffer !== "function") {
    throw new HttpError(400, "Package file is required.");
  }
  if (!String(file.name || "").toLowerCase().endsWith("." + type)) {
    throw new HttpError(400, "Uploaded file extension must match ." + type + ".");
  }
  if (file.size <= 0 || file.size > MAX_PLUGIN_BYTES) {
    throw new HttpError(400, "Package must be between 1 byte and 5 MB.");
  }

  const firestoreToken = env.FIREBASE_SERVICE_ACCOUNT
    ? await getServiceAccessToken(env.FIREBASE_SERVICE_ACCOUNT, fetcher)
    : idToken;

  const [userDoc, pendingDoc] = await Promise.all([
    firestoreGet(projectId, "users/" + user.uid, firestoreToken, fetcher),
    firestoreGet(projectId, "pendingUploads/" + user.uid, firestoreToken, fetcher)
  ]);

  if (!userDoc) {
    throw new HttpError(403, "User profile not found. Reload and sign in again.");
  }
  if (userDoc.banned === true) {
    throw new HttpError(403, "This account is suspended from uploading.");
  }
  if (pendingDoc) {
    throw new HttpError(409, "You already have a submission waiting for review.");
  }

  const today = todayUtc();
  const sameDay = userDoc.lastUploadDay === today;
  const usedToday = sameDay && typeof userDoc.uploadCountToday === "number" ? userDoc.uploadCountToday : 0;
  if (usedToday >= DAILY_UPLOAD_LIMIT) {
    throw new HttpError(429, "Daily upload limit reached (3 per day).");
  }
  if (!env.FIREBASE_SERVICE_ACCOUNT && typeof userDoc.uploadCountToday === "number" && userDoc.uploadCountToday >= DAILY_UPLOAD_LIMIT) {
    throw new HttpError(429, "Daily upload limit reached (3 per day).");
  }

  let metadata = null;
  if (typeof rawMeta === "string" && rawMeta.trim()) {
    try {
      metadata = JSON.parse(rawMeta);
    } catch {
      throw new HttpError(400, "Invalid metadata JSON.");
    }
  }

  const fileRepoPath = "files/" + type + "/" + pluginId + "-" + version + "." + type;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha = await commitFileToGitHub(
    env,
    fileRepoPath,
    bytes,
    "Upload " + type + ": " + pluginId + " v" + version,
    fetcher
  );

  let firestoreCommitted = false;
  if (env.FIREBASE_SERVICE_ACCOUNT && metadata) {
    try {
      await commitUploadFirestore(env, user, { ...metadata, pluginId, type, version, mode, fileSize: file.size }, fileRepoPath, usedToday, today, fetcher);
      firestoreCommitted = true;
    } catch (error) {
      await deleteFileFromGitHub(env, fileRepoPath, "Rollback failed submission: " + pluginId, fetcher).catch(() => {});
      throw error;
    }
  }

  return {
    status: 201,
    body: {
      ok: true,
      fileRepoPath,
      sha,
      firestoreCommitted
    }
  };
}

async function handleAdminDeleteFile(request, env, fetcher) {
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const idToken = bearerToken(request);
  const user = await verifyFirebaseIdToken(idToken, projectId, fetcher);
  await requireAdmin(user.uid, idToken, env, fetcher);

  const body = await request.json().catch(() => null);
  const repoPath = String((body && body.path) || "").trim().replace(/^\/+/, "");
  if (!/^files\/(kfpack|kfplug)\/[a-zA-Z0-9._-]+$/.test(repoPath)) {
    throw new HttpError(400, "Invalid plugin file path.");
  }

  const result = await deleteFileFromGitHub(env, repoPath, body && body.message, fetcher);
  return { status: 200, body: result };
}

async function uploadAssetFile(form, pathPrefix, env, fetcher, fallbackName) {
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function") {
    throw new HttpError(400, "Image file is required.");
  }
  const match = /\.(png|jpe?g)$/i.exec(String(file.name || ""));
  if (!match) {
    throw new HttpError(400, "Only .png or .jpg images are allowed.");
  }
  if (file.size <= 0 || file.size > 2 * 1024 * 1024) {
    throw new HttpError(400, "Image must be 2 MB or smaller.");
  }
  const ext = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
  const rawSlug = String(form.get("name") || fallbackName || file.name.replace(/\.[^.]+$/, "")).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  const slug = (rawSlug || "asset").slice(0, 64);
  const repoPath = pathPrefix + slug + "." + ext;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const uploaded = await upsertFileToGitHub(env, repoPath, bytes, "Upload asset: " + slug + "." + ext, fetcher);
  return { status: 201, body: { ok: true, path: uploaded.path, url: uploaded.url } };
}

async function handleAdminUploadAsset(request, env, fetcher) {
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const idToken = bearerToken(request);
  const user = await verifyFirebaseIdToken(idToken, projectId, fetcher);
  await requireAdmin(user.uid, idToken, env, fetcher);

  const form = await request.formData();
  return uploadAssetFile(form, "files/assets/", env, fetcher);
}

async function handleUserUploadLogo(request, env, fetcher) {
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const idToken = bearerToken(request);
  const user = await verifyFirebaseIdToken(idToken, projectId, fetcher);
  const saToken = env.FIREBASE_SERVICE_ACCOUNT
    ? await getServiceAccessToken(env.FIREBASE_SERVICE_ACCOUNT, fetcher)
    : idToken;
  const userDoc = await firestoreGet(projectId, "users/" + user.uid, saToken, fetcher);
  if (userDoc && userDoc.banned) {
    throw new HttpError(403, "This account is suspended from uploading.");
  }
  const form = await request.formData();
  const safeUid = String(user.uid || "user").replace(/[^a-zA-Z0-9_-]+/g, "").slice(0, 24);
  return uploadAssetFile(form, "files/assets/plugins/" + safeUid + "-", env, fetcher);
}

function cleanHttpUrl(raw) {
  const val = String(raw || "").trim();
  if (!val) return "";
  try {
    const parsed = new URL(val);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href.slice(0, 500);
    }
  } catch {}
  return "";
}

async function listFirestoreCollectionDocs(projectId, colPath, authToken, fetcher) {
  const res = await fetcher(firestoreDocUrl(projectId, colPath) + "?pageSize=100", {
    headers: { Authorization: "Bearer " + authToken }
  });
  if (res.status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new HttpError(502, "Could not list Firestore collection " + colPath + ".");
  }
  const json = await res.json().catch(() => ({}));
  return Array.isArray(json.documents) ? json.documents : [];
}

async function patchCatalogPlugin(projectId, saToken, pluginId, updater, fetcher) {
  const catalog = await firestoreGet(projectId, "catalog/main", saToken, fetcher);
  if (!catalog || !Array.isArray(catalog.plugins)) {
    return;
  }
  const nextPlugins = updater(catalog.plugins);
  const basePath = "projects/" + projectId + "/databases/(default)/documents";
  const commitUrl = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) + "/databases/(default)/documents:commit";
  await fetcher(commitUrl, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + saToken,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      writes: [{
        update: {
          name: basePath + "/catalog/main",
          fields: encodeFields({ plugins: nextPlugins })
        },
        updateMask: { fieldPaths: ["plugins", "updatedAt"] },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
      }]
    })
  });
}

async function handlePluginManage(request, env, fetcher) {
  if (!env.FIREBASE_SERVICE_ACCOUNT) {
    throw new HttpError(500, "Server configuration missing FIREBASE_SERVICE_ACCOUNT.");
  }
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const idToken = bearerToken(request);
  const user = await verifyFirebaseIdToken(idToken, projectId, fetcher);
  const saToken = await getServiceAccessToken(env.FIREBASE_SERVICE_ACCOUNT, fetcher);

  const userDoc = await firestoreGet(projectId, "users/" + user.uid, saToken, fetcher);
  if (userDoc && userDoc.banned) {
    throw new HttpError(403, "This account is suspended.");
  }

  const body = await request.json().catch(() => null);
  const pluginId = String((body && body.pluginId) || "").trim();
  const action = String((body && body.action) || "").trim();
  if (!PLUGIN_ID_RE.test(pluginId)) {
    throw new HttpError(400, "Invalid pluginId.");
  }
  if (action !== "edit" && action !== "delete") {
    throw new HttpError(400, "Invalid action.");
  }

  const plugin = await firestoreGet(projectId, "plugins/" + pluginId, saToken, fetcher);
  if (!plugin) {
    throw new HttpError(404, "Plugin not found.");
  }
  if (plugin.uploaderUid !== user.uid) {
    throw new HttpError(403, "Only the creator who posted this plugin can manage it.");
  }

  const basePath = "projects/" + projectId + "/databases/(default)/documents";
  const commitUrl = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) + "/databases/(default)/documents:commit";

  if (action === "edit") {
    const nextName = String(body.name || "").trim().slice(0, 100);
    if (!nextName) {
      throw new HttpError(400, "Plugin name is required.");
    }
    const nextDesc = String(body.description || "").trim().slice(0, 2000);
    const rawTags = Array.isArray(body.tags) ? body.tags : [];
    const seen = new Set();
    const nextTags = [];
    for (const raw of rawTags) {
      const tag = String(raw || "").trim().toLowerCase().replace(/\s+/g, "-").slice(0, 32);
      if (tag && !seen.has(tag) && nextTags.length < 10) {
        seen.add(tag);
        nextTags.push(tag);
      }
    }
    const nextShot = cleanHttpUrl(body.screenshotURL);
    const writes = [
      {
        update: {
          name: basePath + "/plugins/" + pluginId,
          fields: encodeFields({
            name: nextName,
            description: nextDesc,
            tags: nextTags,
            screenshotURL: nextShot
          })
        },
        updateMask: { fieldPaths: ["name", "description", "tags", "screenshotURL"] }
      },
      {
        update: {
          name: basePath + "/auditLogs/" + crypto.randomUUID(),
          fields: encodeFields({
            actorUid: user.uid,
            actorName: user.name || user.email || "Creator",
            action: "edit",
            targetType: "plugin",
            targetId: pluginId,
            details: "Creator updated listing " + nextName,
            at: null
          })
        },
        currentDocument: { exists: false },
        updateTransforms: [{ fieldPath: "at", setToServerValue: "REQUEST_TIME" }]
      }
    ];

    const res = await fetcher(commitUrl, {
      method: "POST",
      headers: { Authorization: "Bearer " + saToken, "Content-Type": "application/json" },
      body: JSON.stringify({ writes })
    });
    if (!res.ok) {
      throw new HttpError(502, "Failed to save plugin changes.");
    }

    if (plugin.status === "approved") {
      await patchCatalogPlugin(projectId, saToken, pluginId, function (list) {
        return list.map((item) => item && item.id === pluginId
          ? { ...item, name: nextName, description: nextDesc, tags: nextTags, screenshotURL: nextShot }
          : item);
      }, fetcher);
    }
    return { status: 200, body: { ok: true, action: "edit", pluginId } };
  }

  // Delete creator's plugin: remove package binaries from GitHub + delete plugin/versions/pending marker
  const versionDocs = await listFirestoreCollectionDocs(projectId, "plugins/" + pluginId + "/versions", saToken, fetcher);
  const pathsToDelete = new Set();
  if (plugin.fileRepoPath && /^files\/(kfpack|kfplug)\/[a-zA-Z0-9._-]+$/.test(plugin.fileRepoPath)) {
    pathsToDelete.add(plugin.fileRepoPath);
  }
  for (const vDoc of versionDocs) {
    const vData = decodeFirestoreDoc(vDoc);
    if (vData.fileRepoPath && /^files\/(kfpack|kfplug)\/[a-zA-Z0-9._-]+$/.test(vData.fileRepoPath)) {
      pathsToDelete.add(vData.fileRepoPath);
    }
  }
  for (const repoPath of pathsToDelete) {
    await deleteFileFromGitHub(env, repoPath, "Creator deleted plugin: " + pluginId, fetcher);
  }

  const pendingDoc = await firestoreGet(projectId, "pendingUploads/" + user.uid, saToken, fetcher);
  const writes = [
    { delete: basePath + "/plugins/" + pluginId },
    ...versionDocs.map((vDoc) => ({ delete: vDoc.name })),
    {
      update: {
        name: basePath + "/auditLogs/" + crypto.randomUUID(),
        fields: encodeFields({
          actorUid: user.uid,
          actorName: user.name || user.email || "Creator",
          action: "delete",
          targetType: "plugin",
          targetId: pluginId,
          details: "Creator deleted plugin " + (plugin.name || pluginId),
          at: null
        })
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: "at", setToServerValue: "REQUEST_TIME" }]
    }
  ];
  if (pendingDoc && pendingDoc.pluginId === pluginId) {
    writes.push({ delete: basePath + "/pendingUploads/" + user.uid });
  }

  const delRes = await fetcher(commitUrl, {
    method: "POST",
    headers: { Authorization: "Bearer " + saToken, "Content-Type": "application/json" },
    body: JSON.stringify({ writes })
  });
  if (!delRes.ok) {
    throw new HttpError(502, "Failed to delete plugin from Firestore.");
  }

  if (plugin.status === "approved") {
    await patchCatalogPlugin(projectId, saToken, pluginId, function (list) {
      return list.filter((item) => item && item.id !== pluginId);
    }, fetcher);
  }
  return { status: 200, body: { ok: true, action: "delete", pluginId } };
}

async function handleAdminRelease(request, env, fetcher) {
  const projectId = env.FIREBASE_PROJECT_ID || "keyflaw";
  const idToken = bearerToken(request);
  const user = await verifyFirebaseIdToken(idToken, projectId, fetcher);
  await requireAdmin(user.uid, idToken, env, fetcher);

  const ct = String(request.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    const bodyArg = file && typeof file.stream === "function"
      ? { size: file.size, name: file.name, stream: file.stream() }
      : file;
    const result = await createReleaseAndUploadApk(env, {
      tag: form.get("tag"),
      name: form.get("name"),
      body: form.get("body"),
      assetName: form.get("assetName")
    }, bodyArg, fetcher);
    return { status: 201, body: result };
  }

  const url = new URL(request.url);
  const size = Number(request.headers.get("content-length") || 0);
  if (!request.body || size <= 0) {
    throw new HttpError(400, "APK binary stream and Content-Length are required.");
  }
  const result = await createReleaseAndUploadApk(env, {
    tag: url.searchParams.get("tag") || "",
    name: url.searchParams.get("name") || "",
    body: url.searchParams.get("body") || "",
    assetName: url.searchParams.get("assetName") || "app.apk"
  }, { size, name: url.searchParams.get("assetName") || "app.apk", stream: request.body }, fetcher);

  return { status: 201, body: result };
}

export async function handleRequest(request, env = {}, deps = {}) {
  const fetcher = deps.fetcher || fetch;
  const cors = corsHeaders(request, env);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  const pathname = new URL(request.url).pathname;

  try {
    if (request.method === "GET" && pathname === "/") {
      return jsonResponse(200, {
        ok: true,
        service: "keyflaw-store-worker",
        anonymousUpload: false
      }, cors);
    }

    if (request.method === "POST" && (pathname === "/" || pathname === "/upload")) {
      const res = await handleUpload(request, env, fetcher);
      return jsonResponse(res.status, res.body, cors);
    }

    if ((request.method === "POST" && pathname === "/admin/delete-file") || (request.method === "DELETE" && pathname === "/admin/file")) {
      const res = await handleAdminDeleteFile(request, env, fetcher);
      return jsonResponse(res.status, res.body, cors);
    }

    if (request.method === "POST" && pathname === "/admin/release") {
      const res = await handleAdminRelease(request, env, fetcher);
      return jsonResponse(res.status, res.body, cors);
    }

    if (request.method === "POST" && pathname === "/upload-logo") {
      const res = await handleUserUploadLogo(request, env, fetcher);
      return jsonResponse(res.status, res.body, cors);
    }

    if (request.method === "POST" && pathname === "/plugin/manage") {
      const res = await handlePluginManage(request, env, fetcher);
      return jsonResponse(res.status, res.body, cors);
    }

    if (request.method === "POST" && pathname === "/admin/upload-asset") {
      const res = await handleAdminUploadAsset(request, env, fetcher);
      return jsonResponse(res.status, res.body, cors);
    }

    return jsonResponse(404, { ok: false, error: "Endpoint not found." }, cors);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : "Internal server error.";
    return jsonResponse(status, { ok: false, error: message }, cors);
  }
}

export function __resetCachesForTest() {
  jwksCache = { keysByKid: new Map(), expiresAt: 0, fetchedAt: 0 };
  serviceTokenCache = { token: "", expiresAt: 0 };
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  }
};
