const { test, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

let handleRequest;
let resetCaches;
let keyPair;
let publicJwk;

function b64url(input) {
  const bytes = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input);
  return bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signJwt(claims, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Object.assign({ alg: "RS256", typ: "JWT", kid: "test-kid-1" }, overrides.header || {});
  const payload = Object.assign({
    aud: "keyflaw",
    iss: "https://securetoken.google.com/keyflaw",
    sub: "alice-uid",
    email: "alice@example.com",
    name: "Alice",
    iat: now - 10,
    auth_time: now - 10,
    exp: now + 3600
  }, claims);
  const signingInput = b64url(JSON.stringify(header)) + "." + b64url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    overrides.privateKey || keyPair.privateKey,
    Buffer.from(signingInput, "utf8")
  );
  return signingInput + "." + b64url(new Uint8Array(sig));
}

function makeEnv(extra = {}) {
  return Object.assign({
    FIREBASE_PROJECT_ID: "keyflaw",
    GITHUB_OWNER: "rynn-ui",
    GITHUB_REPO: "rynn-ui.github.io",
    GITHUB_BRANCH: "main",
    ALLOWED_ORIGINS: "https://rynn-ui.github.io",
    GITHUB_TOKEN: "ghp_test_token"
  }, extra);
}

function fsDoc(fields) {
  return new Response(JSON.stringify({ fields }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

function createMockFetcher(state = {}) {
  const calls = [];
  const today = new Date().toISOString().slice(0, 10);

  async function fetcher(url, init = {}) {
    calls.push({ url, method: (init.method || "GET").toUpperCase(), init });

    if (url.startsWith("https://www.googleapis.com/service_accounts/v1/jwk/")) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }
      });
    }

    if (url.includes("/documents/users/")) {
      if (state.userMissing) {
        return new Response("Not found", { status: 404 });
      }
      return fsDoc({
        banned: { booleanValue: Boolean(state.banned) },
        uploadCountToday: { integerValue: String(state.uploadCountToday ?? 0) },
        lastUploadDay: { stringValue: state.lastUploadDay ?? today }
      });
    }

    if (url.includes("/documents/pendingUploads/")) {
      if (state.hasPending) {
        return fsDoc({ pluginId: { stringValue: "existing-pack" } });
      }
      return new Response("Not found", { status: 404 });
    }

    if (url.includes("/documents/admins/")) {
      if (state.isAdmin) {
        return fsDoc({ active: { booleanValue: true } });
      }
      return new Response("Not found", { status: 404 });
    }

    if (url.startsWith("https://api.github.com/repos/rynn-ui/rynn-ui.github.io/contents/")) {
      const method = (init.method || "GET").toUpperCase();
      if (method === "PUT") {
        if (state.githubConflict) {
          return new Response(JSON.stringify({ message: "sha wasn't supplied" }), { status: 422 });
        }
        return new Response(JSON.stringify({ content: { sha: "abc123sha" } }), { status: 201 });
      }
      if (method === "GET") {
        if (state.fileMissing) {
          return new Response("Not found", { status: 404 });
        }
        return new Response(JSON.stringify({ sha: "existing-sha" }), { status: 200 });
      }
      if (method === "DELETE") {
        return new Response(JSON.stringify({ commit: { sha: "del-sha" } }), { status: 200 });
      }
    }

    if (url === "https://api.github.com/repos/rynn-ui/rynn-ui.github.io/releases") {
      return new Response(JSON.stringify({
        id: 99,
        tag_name: "v1.5.0",
        html_url: "https://github.com/rynn-ui/rynn-ui.github.io/releases/tag/v1.5.0",
        upload_url: "https://uploads.github.com/repos/rynn-ui/rynn-ui.github.io/releases/99/assets{?name,label}"
      }), { status: 201 });
    }

    if (url.startsWith("https://uploads.github.com/repos/rynn-ui/rynn-ui.github.io/releases/99/assets")) {
      return new Response(JSON.stringify({
        name: "keyflaw-1.5.0.apk",
        size: 1024,
        browser_download_url: "https://github.com/rynn-ui/rynn-ui.github.io/releases/download/v1.5.0/keyflaw-1.5.0.apk"
      }), { status: 201 });
    }

    return new Response("Unexpected fetch: " + url, { status: 500 });
  }

  return { fetcher, calls };
}

before(async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, "..", "worker", "src", "index.js")).href);
  handleRequest = mod.handleRequest;
  resetCaches = mod.__resetCachesForTest;

  keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["sign", "verify"]
  );
  publicJwk = Object.assign(
    await crypto.subtle.exportKey("jwk", keyPair.publicKey),
    { kid: "test-kid-1", alg: "RS256", use: "sig" }
  );
});

beforeEach(() => {
  resetCaches();
});

test("GET / reports health and retired anonymous upload", async () => {
  const res = await handleRequest(new Request("https://worker.test/"), makeEnv());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.anonymousUpload, false);
});

test("anonymous POST upload is rejected with 401", async () => {
  const form = new FormData();
  form.append("file", new File(["zip"], "glow.kfpack"));
  const res = await handleRequest(new Request("https://worker.test/", { method: "POST", body: form }), makeEnv());
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.ok, false);
});

test("expired, wrong-audience, and tampered JWTs are rejected", async () => {
  const { fetcher } = createMockFetcher();
  const expired = await signJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
  const wrongAud = await signJwt({ aud: "other-project" });
  const good = await signJwt({});
  const tampered = good.slice(0, -4) + "AAAA";

  for (const tok of [expired, wrongAud, tampered]) {
    const form = new FormData();
    form.append("file", new File(["zip"], "glow.kfpack"));
    form.append("pluginId", "glow-pack");
    form.append("type", "kfpack");
    form.append("version", "1.0.0");
    const res = await handleRequest(new Request("https://worker.test/", {
      method: "POST",
      headers: { Authorization: "Bearer " + tok },
      body: form
    }), makeEnv(), { fetcher });
    assert.equal(res.status, 401);
  }
});

test("valid upload verifies token, caches JWKS, checks limits, and commits to GitHub", async () => {
  const { fetcher, calls } = createMockFetcher();
  const token = await signJwt({});

  function buildReq() {
    const form = new FormData();
    form.append("file", new File([new Uint8Array([80, 75, 3, 4])], "eclipse.kfplug"));
    form.append("pluginId", "eclipse-masterpack");
    form.append("type", "kfplug");
    form.append("version", "1.0.0");
    return new Request("https://worker.test/upload", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, Origin: "https://rynn-ui.github.io" },
      body: form
    });
  }

  const res1 = await handleRequest(buildReq(), makeEnv(), { fetcher });
  assert.equal(res1.status, 201);
  const body1 = await res1.json();
  assert.equal(body1.ok, true);
  assert.equal(body1.fileRepoPath, "files/kfplug/eclipse-masterpack-1.0.0.kfplug");
  assert.equal(body1.sha, "abc123sha");
  assert.equal(res1.headers.get("access-control-allow-origin"), "https://rynn-ui.github.io");

  // Second request must reuse module-scope JWKS cache (only 1 JWKS fetch total)
  const res2 = await handleRequest(buildReq(), makeEnv(), { fetcher });
  assert.equal(res2.status, 201);
  const jwksCalls = calls.filter((c) => c.url.includes("/service_accounts/v1/jwk/"));
  assert.equal(jwksCalls.length, 1);

  const ghPut = calls.find((c) => c.method === "PUT" && c.url.includes("/contents/files/kfplug/eclipse-masterpack-1.0.0.kfplug"));
  assert.ok(ghPut);
});

test("upload rejects banned user, pending upload, and daily quota >= 3", async () => {
  const token = await signJwt({});
  function buildReq() {
    const form = new FormData();
    form.append("file", new File(["zip"], "pack.kfpack"));
    form.append("pluginId", "glow-pack");
    form.append("type", "kfpack");
    form.append("version", "1.0.0");
    return new Request("https://worker.test/", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: form
    });
  }

  const bannedRes = await handleRequest(buildReq(), makeEnv(), { fetcher: createMockFetcher({ banned: true }).fetcher });
  assert.equal(bannedRes.status, 403);

  const pendingRes = await handleRequest(buildReq(), makeEnv(), { fetcher: createMockFetcher({ hasPending: true }).fetcher });
  assert.equal(pendingRes.status, 409);

  const quotaRes = await handleRequest(buildReq(), makeEnv(), { fetcher: createMockFetcher({ uploadCountToday: 3 }).fetcher });
  assert.equal(quotaRes.status, 429);
});

test("admin delete-file blocks non-admins, guards path, and deletes for admins", async () => {
  const token = await signJwt({});

  const nonAdminRes = await handleRequest(new Request("https://worker.test/admin/delete-file", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ path: "files/kfpack/glow-pack-1.0.0.kfpack" })
  }), makeEnv(), { fetcher: createMockFetcher({ isAdmin: false }).fetcher });
  assert.equal(nonAdminRes.status, 403);

  const badPathRes = await handleRequest(new Request("https://worker.test/admin/delete-file", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ path: "index.html" })
  }), makeEnv(), { fetcher: createMockFetcher({ isAdmin: true }).fetcher });
  assert.equal(badPathRes.status, 400);

  const { fetcher, calls } = createMockFetcher({ isAdmin: true });
  const okRes = await handleRequest(new Request("https://worker.test/admin/delete-file", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ path: "files/kfpack/glow-pack-1.0.0.kfpack" })
  }), makeEnv(), { fetcher });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.deleted, true);
  assert.ok(calls.some((c) => c.method === "DELETE"));
});

test("admin release creates GitHub Release and uploads APK asset", async () => {
  const token = await signJwt({});
  const { fetcher } = createMockFetcher({ isAdmin: true });
  const form = new FormData();
  form.append("tag", "v1.5.0");
  form.append("name", "Keyflaw 1.5.0");
  form.append("body", "Changelog");
  form.append("file", new File([new Uint8Array(1024)], "keyflaw-1.5.0.apk"));

  const res = await handleRequest(new Request("https://worker.test/admin/release", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: form
  }), makeEnv(), { fetcher });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.tag, "v1.5.0");
  assert.ok(body.assetUrl.endsWith("keyflaw-1.5.0.apk"));
});

test("service-account mode resets yesterday quota and commits Firestore atomically", async () => {
  const saPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["sign", "verify"]
  );
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", saPair.privateKey)).toString("base64");
  const pem = "-----BEGIN PRIVATE KEY-----\n" + pkcs8 + "\n-----END PRIVATE KEY-----";
  const saJson = JSON.stringify({ client_email: "worker@keyflaw.iam.gserviceaccount.com", private_key: pem });

  const token = await signJwt({});
  let commitPayload = null;
  const base = createMockFetcher({ uploadCountToday: 3, lastUploadDay: "2020-01-01" });
  const fetcher = async (url, init = {}) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "ya29.mock", expires_in: 3600 }), { status: 200 });
    }
    if (url.endsWith(":commit")) {
      commitPayload = JSON.parse(init.body);
      return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
    }
    return base.fetcher(url, init);
  };

  const form = new FormData();
  form.append("file", new File([new Uint8Array([80, 75, 3, 4])], "glow.kfpack"));
  form.append("pluginId", "glow-pack");
  form.append("type", "kfpack");
  form.append("version", "1.0.0");
  form.append("metadata", JSON.stringify({
    name: "Glow Pack",
    author: "Alice",
    description: "Nice glow",
    tags: ["glow"],
    effects: ["Soft Glow"],
    paramsPreview: "",
    versionCode: 1
  }));

  const res = await handleRequest(new Request("https://worker.test/", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: form
  }), makeEnv({ FIREBASE_SERVICE_ACCOUNT: saJson }), { fetcher });

  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.firestoreCommitted, true);
  assert.ok(commitPayload && Array.isArray(commitPayload.writes));
  assert.equal("transactionTime" in commitPayload, false);
  assert.equal(commitPayload.writes.length, 4);
  const userWrite = commitPayload.writes.find((w) => w.update.name.endsWith("/users/alice-uid"));
  assert.equal(userWrite.update.fields.uploadCountToday.integerValue, "1");
});

test("admin upload-asset uploads png icon for admins", async () => {
  const token = await signJwt({});
  const { fetcher } = createMockFetcher({ isAdmin: true, fileMissing: true });
  const form = new FormData();
  form.append("name", "keyflaw");
  form.append("file", new File([new Uint8Array([137, 80, 78, 71])], "icon.png", { type: "image/png" }));

  const res = await handleRequest(new Request("https://worker.test/admin/upload-asset", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: form
  }), makeEnv(), { fetcher });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.path, "files/assets/keyflaw.png");
  assert.ok(body.url.endsWith("/files/assets/keyflaw.png"));
});

test("upload-logo uploads png logo for signed-in users and blocks banned users", async () => {
  const token = await signJwt({});
  const { fetcher } = createMockFetcher({ fileMissing: true });
  const form = new FormData();
  form.append("name", "eclipse-pack");
  form.append("file", new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" }));

  const res = await handleRequest(new Request("https://worker.test/upload-logo", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: form
  }), makeEnv(), { fetcher });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.path, "files/assets/plugins/alice-uid-eclipse-pack.png");

  const bannedMock = createMockFetcher({ banned: true, fileMissing: true });
  const bannedForm = new FormData();
  bannedForm.append("name", "eclipse-pack");
  bannedForm.append("file", new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" }));
  const bannedRes = await handleRequest(new Request("https://worker.test/upload-logo", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: bannedForm
  }), makeEnv(), { fetcher: bannedMock.fetcher });
  assert.equal(bannedRes.status, 403);
});

test("plugin manage allows owner edit and delete, and blocks non-owner", async () => {
  const saPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", saPair.privateKey)).toString("base64");
  const pem = "-----BEGIN PRIVATE KEY-----\n" + pkcs8 + "\n-----END PRIVATE KEY-----";
  const saJson = JSON.stringify({ client_email: "worker@keyflaw.iam.gserviceaccount.com", private_key: pem });

  const aliceToken = await signJwt({ sub: "alice-uid", user_id: "alice-uid" });
  const bobToken = await signJwt({ sub: "bob-uid", user_id: "bob-uid" });
  let pluginDoc = {
    fields: {
      name: { stringValue: "Glow Pack" },
      description: { stringValue: "Old" },
      status: { stringValue: "approved" },
      uploaderUid: { stringValue: "alice-uid" },
      fileRepoPath: { stringValue: "files/kfpack/glow-pack-1.0.0.kfpack" }
    }
  };
  let commitCalls = [];
  const base = createMockFetcher({});
  const fetcher = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "ya29.mock", expires_in: 3600 }), { status: 200 });
    }
    if (url.endsWith("/documents/users/alice-uid") || url.endsWith("/documents/users/bob-uid")) {
      return new Response(JSON.stringify({ fields: { banned: { booleanValue: false } } }), { status: 200 });
    }
    if (url.endsWith("/documents/plugins/glow-pack")) {
      return new Response(JSON.stringify(pluginDoc), { status: 200 });
    }
    if (url.includes("/documents/plugins/glow-pack/versions")) {
      return new Response(JSON.stringify({ documents: [] }), { status: 200 });
    }
    if (url.endsWith("/documents/pendingUploads/alice-uid")) {
      return new Response(JSON.stringify({}), { status: 404 });
    }
    if (url.endsWith("/documents/catalog/main")) {
      return new Response(JSON.stringify({
        fields: {
          plugins: {
            arrayValue: {
              values: [{ mapValue: { fields: { id: { stringValue: "glow-pack" }, name: { stringValue: "Glow Pack" } } } }]
            }
          }
        }
      }), { status: 200 });
    }
    if (url.endsWith(":commit")) {
      commitCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
    }
    if (url.startsWith("https://api.github.com/")) {
      if (method === "GET") return new Response(JSON.stringify({ sha: "abc" }), { status: 200 });
      if (method === "DELETE") return new Response(JSON.stringify({ commit: { sha: "del" } }), { status: 200 });
    }
    return base.fetcher(url, init);
  };

  const forbiddenRes = await handleRequest(new Request("https://worker.test/plugin/manage", {
    method: "POST",
    headers: { Authorization: "Bearer " + bobToken, "Content-Type": "application/json" },
    body: JSON.stringify({ pluginId: "glow-pack", action: "edit", name: "Hacked" })
  }), makeEnv({ FIREBASE_SERVICE_ACCOUNT: saJson }), { fetcher });
  assert.equal(forbiddenRes.status, 403);

  const editRes = await handleRequest(new Request("https://worker.test/plugin/manage", {
    method: "POST",
    headers: { Authorization: "Bearer " + aliceToken, "Content-Type": "application/json" },
    body: JSON.stringify({
      pluginId: "glow-pack",
      action: "edit",
      name: "Glow Pack Pro",
      description: "Updated",
      tags: ["glow", "pro"],
      screenshotURL: "https://raw.githubusercontent.com/rynn-ui/rynn-ui.github.io/main/files/assets/plugins/glow.png"
    })
  }), makeEnv({ FIREBASE_SERVICE_ACCOUNT: saJson }), { fetcher });
  assert.equal(editRes.status, 200);
  assert.ok(commitCalls.length >= 2);

  const delRes = await handleRequest(new Request("https://worker.test/plugin/manage", {
    method: "POST",
    headers: { Authorization: "Bearer " + aliceToken, "Content-Type": "application/json" },
    body: JSON.stringify({ pluginId: "glow-pack", action: "delete" })
  }), makeEnv({ FIREBASE_SERVICE_ACCOUNT: saJson }), { fetcher });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.action, "delete");
});

test("admin release supports raw binary streaming without multipart buffering", async () => {
  const token = await signJwt({});
  const { fetcher, calls } = createMockFetcher({ isAdmin: true });
  const apkBytes = new Uint8Array(2048);

  const res = await handleRequest(new Request("https://worker.test/admin/release?tag=v1.7.0&name=KeyflawX&assetName=KeyflawX-1.7.0.apk&body=Notes", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": String(apkBytes.byteLength)
    },
    body: apkBytes
  }), makeEnv(), { fetcher });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.assetName, "keyflaw-1.5.0.apk");
  assert.ok(calls.some((c) => c.url.includes("uploads.github.com/") && c.url.includes("KeyflawX-1.7.0.apk")));
});
