#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const PLUGINS_DIR = path.join(ROOT, "plugins");
const DEST_DIR = path.join(ROOT, "files", "kfpack");
const APPROVE_WORKFLOW = path.join(ROOT, ".github", "workflows", "approve.yml");
const PROJECT_ID = "keyflaw";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

function parseArgs(argv) {
  const out = { apply: false, filesOnly: false, cleanLegacy: true, adminUid: process.env.ADMIN_UID || "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") out.apply = true;
    else if (arg === "--dry-run") out.apply = false;
    else if (arg === "--files-only") out.filesOnly = true;
    else if (arg === "--keep-legacy") out.cleanLegacy = false;
    else if (arg === "--admin-uid" && argv[i + 1]) out.adminUid = argv[++i];
  }
  return out;
}

function slugifyId(raw) {
  let clean = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  if (!clean) clean = "plugin-pkg";
  if (!/^[a-z0-9]/.test(clean)) clean = "p-" + clean;
  if (clean.length < 3) clean = (clean + "-pkg").slice(0, 64);
  return clean.slice(0, 64);
}

function parseTags(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw || "").split(",")) {
    const tag = part.trim().toLowerCase().replace(/\s+/g, "-");
    if (!tag || seen.has(tag) || out.length >= 10) continue;
    if (out.join("").length + tag.length > 200) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function parseZip(buffer) {
  let eocd = -1;
  const minOff = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOff; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a valid ZIP archive");

  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = Object.create(null);

  for (let i = 0; i < total; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Bad central directory");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.slice(offset + 46, offset + 46 + nameLen).toString("utf8").replace(/\\/g, "/").replace(/^\.\//, "");
    offset += 46 + nameLen + extraLen + commentLen;
    if (name && !name.endsWith("/")) {
      entries[name] = { name, method, compressedSize, localHeaderOffset };
    }
  }
  return { buffer, entries };
}

function readZipJson(zip, name) {
  const entry = zip.entries[name];
  if (!entry) return null;
  const lh = entry.localHeaderOffset;
  const nlen = zip.buffer.readUInt16LE(lh + 26);
  const elen = zip.buffer.readUInt16LE(lh + 28);
  const raw = zip.buffer.slice(lh + 30 + nlen + elen, lh + 30 + nlen + elen + entry.compressedSize);
  const plain = entry.method === 0 ? raw : zlib.inflateRawSync(raw);
  return JSON.parse(plain.toString("utf8").replace(/^\uFEFF/, ""));
}

function summarizeParams(effectName, effectDoc) {
  const list = Array.isArray(effectDoc.params) ? effectDoc.params
    : Array.isArray(effectDoc.parameters) ? effectDoc.parameters : [];
  const labels = list.slice(0, 8).map((p) => String(p.label || p.key || p.id || "").trim()).filter(Boolean);
  if (!labels.length) return "";
  const suffix = list.length > 8 ? ` (+${list.length - 8} more)` : "";
  return `${effectName}: ${labels.join(", ")}${suffix}`;
}

function extractKfpack(filePath) {
  const buf = fs.readFileSync(filePath);
  const zip = parseZip(buf);
  const suite = readZipJson(zip, "suite.json");
  if (!suite) throw new Error(`Missing suite.json in ${path.basename(filePath)}`);

  const seenPaths = new Set();
  const effectPaths = [];
  const addPath = (p) => {
    if (zip.entries[p] && !seenPaths.has(p)) {
      seenPaths.add(p);
      effectPaths.push(p);
    }
  };
  if (Array.isArray(suite.effects)) {
    for (const id of suite.effects) {
      if (typeof id === "string" && id.trim()) addPath(`effects/${id.trim()}/effect.json`);
    }
  }
  for (const name of Object.keys(zip.entries)) {
    if (/^effects\/[^/]+\/effect\.json$/i.test(name)) addPath(name);
  }
  addPath("effect.json");

  const effectNames = [];
  const seenEffects = new Set();
  const paramLines = [];
  const categories = [];
  if (typeof suite.category === "string" && suite.category.trim()) categories.push(suite.category.trim());

  for (const ep of effectPaths.slice(0, 100)) {
    const doc = readZipJson(zip, ep);
    if (!doc) continue;
    const label = String(doc.name || doc.id || "").trim();
    if (label && !seenEffects.has(label) && effectNames.length < 100) {
      seenEffects.add(label);
      effectNames.push(label);
    }
    if (typeof doc.category === "string" && doc.category.trim()) categories.push(doc.category.trim());
    const sum = summarizeParams(label || "Effect", doc);
    if (sum && paramLines.length < 12) paramLines.push(sum);
  }
  if (!effectNames.length && Array.isArray(suite.effects)) {
    for (const id of suite.effects.slice(0, 100)) {
      const clean = String(id || "").trim();
      if (clean && !seenEffects.has(clean)) {
        seenEffects.add(clean);
        effectNames.push(clean);
      }
    }
  }

  const baseName = path.basename(filePath, ".kfpack").replace(/-\d{9,}$/, "");
  const pluginId = slugifyId(suite.id || suite.name || baseName);
  const version = String(suite.version || "1.0.0").trim().slice(0, 40);
  const versionCode = Number.isFinite(Number(suite.versionCode)) && Number(suite.versionCode) >= 0 ? Math.floor(Number(suite.versionCode)) : 1;
  const author = String(suite.author || "Keyflaw creator").trim().slice(0, 80);

  return {
    sourceFile: filePath,
    fileName: path.basename(filePath),
    isTimestamped: /-\d{9,}\.kfpack$/i.test(path.basename(filePath)),
    pluginId,
    fileRepoPath: `files/kfpack/${pluginId}-${version}.kfpack`,
    doc: {
      type: "kfpack",
      name: String(suite.name || baseName).trim().slice(0, 100),
      author,
      description: String(suite.description || "").trim().slice(0, 2000),
      tags: parseTags(categories.join(",")),
      screenshotURL: "",
      version,
      versionCode,
      effects: effectNames,
      paramsPreview: paramLines.join("\n").slice(0, 1000),
      status: "approved",
      rejectReason: "",
      uploaderUid: "migration",
      uploaderName: author,
      fileRepoPath: `files/kfpack/${pluginId}-${version}.kfpack`,
      fileSize: buf.length,
      downloadCount: 0,
      featured: false,
      featuredOrder: 0,
      ratingAvg: 0,
      ratingCount: 0
    }
  };
}

function loadAndDedupePlugins() {
  if (!fs.existsSync(PLUGINS_DIR)) {
    throw new Error("plugins/ directory not found (already migrated?)");
  }
  const files = fs.readdirSync(PLUGINS_DIR)
    .filter((f) => f.toLowerCase().endsWith(".kfpack"))
    .sort()
    .map((f) => path.join(PLUGINS_DIR, f));

  const extracted = files.map(extractKfpack);
  const byKey = new Map();
  const duplicates = [];

  for (const item of extracted) {
    const key = `${item.pluginId}@${item.doc.version}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }
    if (existing.isTimestamped && !item.isTimestamped) {
      duplicates.push(existing.fileName);
      byKey.set(key, item);
    } else {
      duplicates.push(item.fileName);
    }
  }

  return {
    totalFiles: files.length,
    unique: Array.from(byKey.values()),
    duplicates
  };
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) fields[k] = toFirestoreValue(v);
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function encodeFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) fields[k] = toFirestoreValue(v);
  return fields;
}

function b64url(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getFirestoreAccessToken() {
  if (process.env.FIRESTORE_ACCESS_TOKEN) {
    return process.env.FIRESTORE_ACCESS_TOKEN.trim();
  }
  let saJson = process.env.FIREBASE_SERVICE_ACCOUNT || "";
  if (!saJson && process.env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
    saJson = fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8");
  }
  if (!saJson) {
    throw new Error("Missing Firestore credentials. Set GOOGLE_APPLICATION_CREDENTIALS, FIREBASE_SERVICE_ACCOUNT, or FIRESTORE_ACCESS_TOKEN.");
  }
  const sa = JSON.parse(saJson);
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600
  }));
  const signingInput = `${header}.${claim}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), sa.private_key);
  const assertion = `${signingInput}.${b64url(sig)}`;

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(assertion)}`
  });
  if (!res.ok) throw new Error(`OAuth token exchange failed: HTTP ${res.status}`);
  const data = await res.json();
  return data.access_token;
}

async function writeFirestore(unique, adminUid) {
  const token = await getFirestoreAccessToken();
  const basePath = `projects/${PROJECT_ID}/databases/(default)/documents`;
  const nowIso = new Date().toISOString();
  const writes = [];

  for (const item of unique) {
    const fields = encodeFields(Object.assign({}, item.doc, {
      uploaderUid: adminUid || "migration"
    }));
    writes.push({
      update: { name: `${basePath}/plugins/${item.pluginId}`, fields },
      updateTransforms: [
        { fieldPath: "submittedAt", setToServerValue: "REQUEST_TIME" },
        { fieldPath: "reviewedAt", setToServerValue: "REQUEST_TIME" }
      ]
    });
  }

  const catalogPlugins = unique.map((item) => Object.assign({ id: item.pluginId, submittedAt: nowIso, reviewedAt: nowIso }, item.doc, {
    uploaderUid: adminUid || "migration"
  }));

  writes.push({
    update: {
      name: `${basePath}/catalog/main`,
      fields: encodeFields({ plugins: catalogPlugins, apps: [] })
    },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }]
  });

  if (adminUid) {
    writes.push({
      update: {
        name: `${basePath}/admins/${adminUid}`,
        fields: encodeFields({ active: true, role: "owner" })
      },
      updateTransforms: [{ fieldPath: "addedAt", setToServerValue: "REQUEST_TIME" }]
    });
  }

  const res = await fetch(`https://firestore.googleapis.com/v1/${basePath}:commit`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ writes })
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Firestore commit failed (${res.status}): ${err}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { totalFiles, unique, duplicates } = loadAndDedupePlugins();

  console.log(`Scanned ${totalFiles} .kfpack files -> ${unique.length} unique plugins (${duplicates.length} timestamped duplicates removed):`);
  if (duplicates.length) console.log("Duplicates skipped:", duplicates.join(", "));
  for (const item of unique) {
    console.log(`  - ${item.pluginId} (${item.doc.name} v${item.doc.version}, ${item.doc.effects.length} effects) -> ${item.fileRepoPath}`);
  }

  if (!args.apply) {
    console.log("\nDry run complete. Re-run with --apply (and --admin-uid <UID> + Firestore credentials, or --files-only) to execute.");
    return;
  }

  fs.mkdirSync(DEST_DIR, { recursive: true });
  for (const item of unique) {
    const dest = path.join(ROOT, item.fileRepoPath);
    fs.copyFileSync(item.sourceFile, dest);
  }
  console.log(`Copied ${unique.length} packages to files/kfpack/.`);

  if (!args.filesOnly) {
    await writeFirestore(unique, args.adminUid);
    console.log(`Committed ${unique.length} plugin docs + catalog/main${args.adminUid ? " + admins/" + args.adminUid : ""} to Firestore.`);
  }

  if (args.cleanLegacy) {
    fs.rmSync(PLUGINS_DIR, { recursive: true, force: true });
    if (fs.existsSync(APPROVE_WORKFLOW)) fs.unlinkSync(APPROVE_WORKFLOW);
    console.log("Removed legacy plugins/ folder and .github/workflows/approve.yml.");
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Migration error:", err.message);
    process.exit(1);
  });
}

module.exports = { extractKfpack, loadAndDedupePlugins, slugifyId, parseTags };
