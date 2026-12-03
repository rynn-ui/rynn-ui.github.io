const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");

const ROOT = path.resolve(__dirname, "..");
const EDGE_PATH = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".kfpack": "application/octet-stream",
  ".kfplug": "application/octet-stream"
};

function makeUpdatedEmpBuffer() {
  // Clone EMP.kfplug and bump manifest.json version to 1.1.0 (versionCode: 2) in a fresh stored zip
  const orig = fs.readFileSync(path.join(ROOT, "EMP.kfplug"));
  let eocd = -1;
  for (let i = orig.length - 22; i >= Math.max(0, orig.length - 65557); i--) {
    if (orig.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  const total = orig.readUInt16LE(eocd + 10);
  let off = orig.readUInt32LE(eocd + 16);
  const files = [];
  for (let i = 0; i < total; i++) {
    const m = orig.readUInt16LE(off + 10), c = orig.readUInt32LE(off + 20), n = orig.readUInt16LE(off + 28), e = orig.readUInt16LE(off + 30), cl = orig.readUInt16LE(off + 32), lh = orig.readUInt32LE(off + 42);
    const name = orig.slice(off + 46, off + 46 + n).toString("utf8");
    off += 46 + n + e + cl;
    if (name.endsWith("/")) continue;
    const ln = orig.readUInt16LE(lh + 26), le = orig.readUInt16LE(lh + 28);
    const raw = orig.slice(lh + 30 + ln + le, lh + 30 + ln + le + c);
    let plain = m === 0 ? raw : zlib.inflateRawSync(raw);
    if (name === "manifest.json") {
      const mJson = JSON.parse(plain.toString("utf8"));
      mJson.version = "1.1.0";
      mJson.versionCode = 2;
      plain = Buffer.from(JSON.stringify(mJson), "utf8");
    }
    files.push({ name, data: plain });
  }
  return buildSimpleStoreZip(files);
}

function buildSimpleStoreZip(files) {
  const parts = [];
  const cds = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(f.data.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    parts.push(lh, nameBuf, f.data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt32LE(f.data.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cds.push(cd, nameBuf);
    offset += 30 + nameBuf.length + f.data.length;
  }
  const cdBuf = Buffer.concat(cds);
  const eocdOut = Buffer.alloc(22);
  eocdOut.writeUInt32LE(0x06054b50, 0);
  eocdOut.writeUInt16LE(files.length, 8);
  eocdOut.writeUInt16LE(files.length, 10);
  eocdOut.writeUInt32LE(cdBuf.length, 12);
  eocdOut.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocdOut]);
}

function makeSampleApkBuffer() {
  const png = fs.readFileSync(path.join(ROOT, "icons/icon-192.png"));
  return buildSimpleStoreZip([{ name: "res/mipmap-xxxhdpi-v4/ic_launcher.png", data: png }]);
}

function createSharedBackend() {
  const store = {
    "admins/admin1": { active: true, role: "owner" },
    "users/admin1": { displayName: "Rynn Admin", email: "rynn@example.com", banned: false, uploadCountToday: 0, lastUploadDay: "" },
    "users/user1": { displayName: "Alice Creator", email: "alice@example.com", banned: false, uploadCountToday: 0, lastUploadDay: "" },
    "catalog/main": { plugins: [], apps: [] }
  };
  let currentUid = "user1";
  const updatedEmpBuf = makeUpdatedEmpBuffer();
  const sampleApkBuf = makeSampleApkBuffer();

  function listCol(prefix) {
    const depth = prefix.split("/").length;
    return Object.keys(store)
      .filter((k) => k.startsWith(prefix + "/") && k.split("/").length === depth + 1)
      .map((k) => ({ id: k.split("/").pop(), data: store[k] }));
  }

  return {
    updatedEmpBuf,
    sampleApkBuf,
    setUser(uid) { currentUid = uid; },
    getUser() {
      const u = store["users/" + currentUid] || { displayName: currentUid, email: currentUid + "@example.com" };
      return { uid: currentUid, displayName: u.displayName, email: u.email, photoURL: "" };
    },
    handleApi(req, res) {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const url = new URL(req.url, "http://127.0.0.1");
        if (url.pathname === "/__mock/user") {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          if (body.uid) currentUid = body.uid;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(this.getUser()));
          return;
        }
        if (url.pathname === "/__mock/worker/upload-logo") {
          const origin = "http://" + (req.headers.host || "127.0.0.1");
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, path: "files/assets/plugins/user1-emp.png", url: origin + "/icons/icon-192.png" }));
          return;
        }
        if (url.pathname === "/__mock/worker/plugin/manage") {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const pluginPath = "plugins/" + body.pluginId;
          const existing = store[pluginPath];
          if (!existing || existing.uploaderUid !== currentUid) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Forbidden" }));
            return;
          }
          if (body.action === "edit") {
            store[pluginPath] = Object.assign({}, existing, {
              name: body.name,
              description: body.description,
              tags: body.tags,
              screenshotURL: body.screenshotURL || ""
            });
            if (store["catalog/main"] && Array.isArray(store["catalog/main"].plugins)) {
              store["catalog/main"].plugins = store["catalog/main"].plugins.map((p) => p.id === body.pluginId
                ? Object.assign({}, p, { name: body.name, description: body.description, tags: body.tags, screenshotURL: body.screenshotURL || "" })
                : p);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, action: "edit" }));
            return;
          }
          if (body.action === "delete") {
            delete store[pluginPath];
            Object.keys(store).filter((k) => k.startsWith(pluginPath + "/")).forEach((k) => delete store[k]);
            if (store["pendingUploads/" + currentUid] && store["pendingUploads/" + currentUid].pluginId === body.pluginId) {
              delete store["pendingUploads/" + currentUid];
            }
            if (store["catalog/main"] && Array.isArray(store["catalog/main"].plugins)) {
              store["catalog/main"].plugins = store["catalog/main"].plugins.filter((p) => p.id !== body.pluginId);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, action: "delete" }));
            return;
          }
        }
        if (url.pathname === "/__mock/worker/admin/upload-asset") {
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, path: "files/assets/keyflaw.png", url: "/icons/icon-192.png" }));
          return;
        }
        if (url.pathname === "/__mock/worker/admin/release") {
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, releaseId: 1, tag: "v1.5.0", assetUrl: "https://github.com/rynn-ui/rynn-ui.github.io/releases/download/v1.5.0/keyflaw-1.5.0.apk", size: 99000000 }));
          return;
        }
        if (url.pathname === "/__mock/worker/admin/delete-file") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, deleted: true }));
          return;
        }
        if (url.pathname === "/__mock/worker") {
          const raw = Buffer.concat(chunks).toString("latin1");
          const getField = (name) => {
            const m = new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]+)`).exec(raw);
            return m ? m[1] : "";
          };
          const pluginId = getField("pluginId") || "pkg";
          const type = getField("type") || "kfplug";
          const version = getField("version") || "1.0.0";
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, fileRepoPath: `files/${type}/${pluginId}-${version}.${type}`, sha: "mocksha", firestoreCommitted: false }));
          return;
        }
        if (url.pathname === "/__mock/db") {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (body.op === "get") {
            const exists = Object.prototype.hasOwnProperty.call(store, body.path);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ exists, data: exists ? store[body.path] : null }));
            return;
          }
          if (body.op === "query") {
            let docs = listCol(body.path);
            for (const f of body.filters || []) {
              docs = docs.filter((d) => d.data[f[0]] === f[1]);
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ docs }));
            return;
          }
          if (body.op === "batch") {
            for (const w of body.writes || []) {
              if (w.op === "set") {
                store[w.path] = w.merge && store[w.path] ? Object.assign({}, store[w.path], w.data) : Object.assign({}, w.data);
              } else if (w.op === "update") {
                store[w.path] = Object.assign({}, store[w.path] || {}, w.data);
              } else if (w.op === "delete") {
                delete store[w.path];
              }
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
            return;
          }
        }
        res.writeHead(404);
        res.end();
      });
    }
  };
}

function makeStubScript(baseUrl, initialUser) {
  return `
window.KEYFLAW_UPLOAD_URL = "${baseUrl}/__mock/worker";
window.firebase = (function () {
  var currentUser = ${JSON.stringify(initialUser)};
  currentUser.getIdToken = function () { return Promise.resolve("mock-id-token"); };

  function syncCall(body) {
    return fetch("${baseUrl}/__mock/db", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (r) { return r.json(); });
  }

  function resolveValues(obj) {
    var out = {};
    Object.keys(obj || {}).forEach(function (k) {
      var v = obj[k];
      if (v && v.__ts) out[k] = new Date().toISOString();
      else if (v && v.__inc) out[k] = v.n;
      else out[k] = v;
    });
    return out;
  }

  function makeQuery(prefix, filters) {
    return {
      where: function (field, op, val) { return makeQuery(prefix, filters.concat([[field, val]])); },
      orderBy: function () { return makeQuery(prefix, filters); },
      limit: function () { return makeQuery(prefix, filters); },
      get: function () {
        return syncCall({ op: "query", path: prefix, filters: filters }).then(function (res) {
          var docs = res.docs.map(function (d) {
            return { id: d.id, exists: true, data: function () { return d.data; } };
          });
          return { docs: docs, size: docs.length, empty: docs.length === 0 };
        });
      }
    };
  }

  function docRef(path) {
    return {
      id: path.split("/").pop(),
      path: path,
      get: function () {
        return syncCall({ op: "get", path: path }).then(function (res) {
          return { id: path.split("/").pop(), exists: res.exists, data: function () { return res.data; } };
        });
      },
      set: function (data, opts) {
        return syncCall({ op: "batch", writes: [{ op: "set", path: path, data: resolveValues(data), merge: Boolean(opts && opts.merge) }] });
      },
      update: function (data) {
        return syncCall({ op: "batch", writes: [{ op: "update", path: path, data: resolveValues(data) }] });
      },
      delete: function () {
        return syncCall({ op: "batch", writes: [{ op: "delete", path: path }] });
      },
      collection: function (sub) { return colRef(path + "/" + sub); }
    };
  }

  function colRef(path) {
    var q = makeQuery(path, []);
    q.doc = function (id) { return docRef(path + "/" + (id || ("doc_" + Math.random().toString(36).slice(2, 9)))); };
    q.add = function (data) { var r = q.doc(); return r.set(data).then(function () { return r; }); };
    return q;
  }

  var db = {
    collection: function (name) { return colRef(name); },
    batch: function () {
      var writes = [];
      return {
        set: function (ref, data, opts) { writes.push({ op: "set", path: ref.path, data: resolveValues(data), merge: Boolean(opts && opts.merge) }); },
        update: function (ref, data) { writes.push({ op: "update", path: ref.path, data: resolveValues(data) }); },
        delete: function (ref) { writes.push({ op: "delete", path: ref.path }); },
        commit: function () { return syncCall({ op: "batch", writes: writes }); }
      };
    }
  };

  function firestoreFn() { return db; }
  firestoreFn.FieldValue = {
    serverTimestamp: function () { return { __ts: true }; },
    increment: function (n) { return { __inc: true, n: n }; }
  };

  return {
    apps: [{ name: "default" }],
    app: function () { return this.apps[0]; },
    initializeApp: function () { return this.apps[0]; },
    auth: function () {
      return {
        onAuthStateChanged: function (cb) {
          fetch("${baseUrl}/__mock/user").then(function (r) { return r.json(); }).then(function (u) {
            currentUser = Object.assign(u, { getIdToken: function () { return Promise.resolve("mock-id-token"); } });
            cb(currentUser);
          });
        },
        signInWithPopup: function () { return Promise.resolve({ user: currentUser }); },
        signOut: function () { return Promise.resolve(); }
      };
    },
    firestore: firestoreFn
  };
})();
`;
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
  }
  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        this.listeners.forEach((fn) => fn(msg));
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error("Eval error: " + JSON.stringify(res.exceptionDetails));
    return res.result.value;
  }
  close() { this.ws.close(); }
}

(async () => {
  const backend = createSharedBackend();
  const server = http.createServer((req, res) => {
    const pathname = (req.url || "/").split("?")[0];
    if (pathname === "/sw.js") {
      res.writeHead(404);
      res.end();
      return;
    }
    if (pathname.startsWith("/__mock/")) return backend.handleApi(req, res);
    if (pathname === "/__emp_v2.kfplug") {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(backend.updatedEmpBuf);
      return;
    }
    if (pathname === "/__sample.apk") {
      res.writeHead(200, { "Content-Type": "application/vnd.android.package-archive" });
      res.end(backend.sampleApkBuf);
      return;
    }
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const full = path.resolve(ROOT, decodeURIComponent(rel));
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(full)] || "application/octet-stream" });
    fs.createReadStream(full).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const port = 9340;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kf-e2e-"));
  const edge = spawn(EDGE_PATH, ["--headless=new", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "about:blank"], { stdio: "ignore" });
  let cdp;

  try {
    let wsUrl;
    for (let i = 0; i < 40; i++) {
      try {
        const l = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
        const p = l.find((t) => t.type === "page");
        if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    cdp = new CDP(wsUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "https://www.gstatic.com/firebasejs/*" },
        { urlPattern: "*/sw.js" }
      ]
    });

    const errors = [];
    cdp.listeners.push((msg) => {
      if (msg.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(msg.params.exceptionDetails));
      if (msg.method === "Fetch.requestPaused") {
        const reqUrl = msg.params.request.url;
        const body = reqUrl.includes("firebase-app-compat.js")
          ? makeStubScript(baseUrl, backend.getUser())
          : "/* stubbed */";
        cdp.send("Fetch.fulfillRequest", {
          requestId: msg.params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "application/javascript" }],
          body: Buffer.from(body).toString("base64")
        }).catch(() => {});
      }
    });

    async function go(urlPath, readyExpr) {
      await cdp.send("Page.navigate", { url: baseUrl + urlPath });
      for (let i = 0; i < 60; i++) {
        if (await cdp.eval(`location.href.startsWith("http") && document.readyState === "complete" && (${readyExpr})`)) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      console.error("TIMEOUT STATE on " + urlPath + ":", await cdp.eval(`({ href: location.href, stubUrl: window.KEYFLAW_UPLOAD_URL, sdkVer: window.firebase && window.firebase.SDK_VERSION, hasFb: Boolean(window.firebase), auth: window.KeyflawAuth ? window.KeyflawAuth.current() : null, msg: document.querySelector("[data-auth-message]")?.textContent })`));
      throw new Error("Timed out navigating to " + urlPath);
    }

    async function waitFor(expr, msg) {
      for (let i = 0; i < 60; i++) {
        if (await cdp.eval(expr)) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("Timed out waiting for: " + msg);
    }

    // 1. Creator uploads EMP.kfplug with optional logo on upload.html
    backend.setUser("user1");
    await go("/upload.html", `!document.querySelector("[data-upload-form]").hidden`);
    await cdp.eval(`(async () => {
      const buf = await fetch("${baseUrl}/EMP.kfplug").then(r => r.arrayBuffer());
      const dt = new DataTransfer();
      dt.items.add(new File([buf], "EMP.kfplug"));
      const inp = document.querySelector("[data-upload-file]");
      inp.files = dt.files;
      inp.dispatchEvent(new Event("change"));
      const logoBuf = await fetch("${baseUrl}/icons/icon-192.png").then(r => r.arrayBuffer());
      const ldt = new DataTransfer();
      ldt.items.add(new File([logoBuf], "emp-logo.png", { type: "image/png" }));
      const lInp = document.querySelector("[data-upload-logo]");
      lInp.files = ldt.files;
      lInp.dispatchEvent(new Event("change"));
    })()`);
    await waitFor(`!document.querySelector("[data-upload-submit]").disabled && !document.querySelector("[data-upload-logo-preview]").hidden`, "emp inspect with logo");
    await cdp.eval(`document.querySelector("[data-upload-submit]").click()`);
    await waitFor(`document.querySelector("[data-upload-status]").textContent.includes("Submitted for review") && !document.querySelector("[data-upload-success-modal]").hidden`, "EMP submit");
    assert.ok(await cdp.eval(`document.querySelector("[data-upload-success-modal]").innerText.includes("Submitted for review")`), "Submit confirmation popup must appear");
    await cdp.eval(`document.querySelector("[data-upload-success-close]").click()`);
    assert.equal(await cdp.eval(`document.querySelector("[data-upload-success-modal]").hidden`), true, "Done button should close confirmation popup");

    // Verify my-uploads shows pending
    await go("/my-uploads.html", `document.querySelectorAll(".upload-item").length === 1`);
    assert.ok(await cdp.eval(`document.querySelector(".upload-item").innerText.includes("pending")`));

    // 2. Owner accepts EMP, verifies .kfpack/.kfplug dividers, pins featured, and uses Publish App + Published Apps
    backend.setUser("admin1");
    await go("/admin.html", `!document.querySelector("[data-admin-workspace]").hidden && document.querySelectorAll("[data-admin-tabs] .filter-tab").length === 8 && document.querySelectorAll(".admin-divider-head h2").length >= 2`);
    assert.equal(await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).some(b => b.textContent === "Activity")`), false, "Activity tab must be removed");
    const reviewQueueCheck = await cdp.eval(`(() => {
      const headings = Array.from(document.querySelectorAll(".admin-divider-head h2")).map(h => h.textContent);
      return headings.some(t => t.startsWith(".kfpack Review Queue")) && headings.some(t => t.startsWith(".kfplug Review Queue"));
    })()`);
    assert(reviewQueueCheck, "Review queue must have .kfpack and .kfplug sections");
    assert.equal(await cdp.eval(`document.body.innerText.includes("Screenshot URL")`), false, "Screenshot URL field must not exist in Admin Console");
    await cdp.eval(`Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Accept").click()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Approved")`, "admin approve");

    // Pin featured
    await cdp.eval(`document.querySelectorAll("[data-admin-tabs] .filter-tab")[3].click()`);
    await cdp.eval(`(() => { const row = document.querySelector(".featured-row"); row.querySelector("input[type=checkbox]").checked = true; row.querySelector("input[type=number]").value = "1"; row.querySelector("button").click(); })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Updated featured")`, "admin feature");

    // Publish App single-card flow: extract icon from APK -> auto-load cropper -> Publish with loading modal
    await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).find(b => b.textContent === "Publish App").click()`);
    await waitFor(`document.body.innerText.includes("Publish App") && !!document.querySelector(".logo-cropper")`, "publish app tab");
    assert.equal(await cdp.eval(`Boolean(document.querySelector(".logo-cropper").closest("label") || document.querySelector('input[accept=".apk"]').closest("label"))`), false, "Cropper and APK input must not be wrapped in <label>");
    await cdp.eval(`(async () => {
      const form = document.querySelector("[data-admin-body] form");
      const inputs = form.querySelectorAll("input");
      inputs[0].value = "Keyflaw";
      inputs[1].value = "keyflaw";
      inputs[2].value = "1";
      inputs[3].value = "1.5.0";
      inputs[4].value = "v1.5.0";
      const areas = form.querySelectorAll("textarea");
      areas[0].value = "Official mobile editor.";
      areas[1].value = "Initial release";
      form.querySelector('input[type="checkbox"]').checked = true;
      const buf = await fetch("${baseUrl}/__sample.apk").then(r => r.arrayBuffer());
      const dt = new DataTransfer();
      dt.items.add(new File([buf], "keyflaw-1.5.0.apk", { type: "application/vnd.android.package-archive" }));
      const apkInp = form.querySelector('input[accept=".apk"]');
      apkInp.files = dt.files;
      apkInp.dispatchEvent(new Event("change"));
    })()`);
    await waitFor(`!!document.querySelector(".logo-thumb-pick")`, "apk icon auto-extracted into cropper");
    assert.ok(await cdp.eval(`Boolean(document.querySelector("[data-admin-loading-cancel]"))`), "Loading modal must have a Cancel button");
    // Test Remove APK clears the file input while preserving extracted logo, then re-attach APK for streaming publish
    await cdp.eval(`(() => {
      const rm = Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === "Remove APK");
      if (!rm || rm.hidden) throw new Error("Remove APK button must be visible after picking an APK");
      rm.click();
    })()`);
    assert.equal(await cdp.eval(`document.querySelector('input[accept=".apk"]').files.length === 0 && Boolean(document.querySelector(".logo-thumb-pick"))`), true, "Remove APK should clear file input while preserving extracted icon");
    await cdp.eval(`(async () => {
      const buf = await fetch("${baseUrl}/__sample.apk").then(r => r.arrayBuffer());
      const dt = new DataTransfer();
      dt.items.add(new File([buf], "keyflaw-1.5.0.apk", { type: "application/vnd.android.package-archive" }));
      const apkInp = document.querySelector('input[accept=".apk"]');
      apkInp.files = dt.files;
      apkInp.dispatchEvent(new Event("change"));
    })()`);
    await waitFor(`!!document.querySelector(".logo-thumb-pick")`, "re-attached apk icon");
    await cdp.eval(`document.querySelector("[data-admin-body] form button[type='submit']").click()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Published Keyflaw v1.5.0") && document.querySelector("[data-admin-loading]").hidden`, "publish app v1.5.0");

    // Published Apps tab: click Pencil icon to open inline editor, then Release new version (v1.6.0 via MediaFire link)
    await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).find(b => b.textContent === "Published Apps").click()`);
    await waitFor(`!!document.querySelector('[aria-label="Edit app"]')`, "published apps list");
    await cdp.eval(`document.querySelector('[aria-label="Edit app"]').click()`);
    await waitFor(`Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Save changes")`, "pencil inline editor");
    await cdp.eval(`Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Cancel").click()`);
    await cdp.eval(`Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Release new version").click()`);
    await waitFor(`document.body.innerText.includes("Releasing next version for Keyflaw")`, "release new version prefill");
    await cdp.eval(`(() => {
      const form = document.querySelector("[data-admin-body] form");
      const inputs = form.querySelectorAll("input");
      inputs[3].value = "1.6.0";
      inputs[4].value = "v1.6.0";
      inputs[5].value = "https://www.mediafire.com/file/demo123/keyflaw-1.6.0.apk/file";
      form.querySelectorAll("textarea")[1].value = "Hotfix release";
      form.querySelector("button[type='submit']").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Published Keyflaw v1.6.0")`, "publish new version v1.6.0");
    await cdp.eval(`document.querySelector("[data-admin-refresh]").click()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Admin data refreshed.")`, "admin refresh button");

    // 3. App Store (index.html) shows Play Store card without extra featured small cards, external APK link opens safely in new tab, dark theme persists, Admin Console tab visible only to admins
    await go("/index.html", `document.querySelectorAll(".app-card").length === 1 && !document.querySelector('a.nav-link[href="admin.html"]').hidden`);
    assert.equal(await cdp.eval(`Boolean(document.querySelector("#plugins"))`), false);
    assert.equal(await cdp.eval(`document.querySelectorAll(".featured-card, [data-featured]").length`), 0, "App Store must not render extra small featured cards");
    assert.equal(await cdp.eval(`(() => { const c = document.querySelector(".app-card"); const b = c && c.querySelector(".featured-app-badge"); return Boolean(c && c.classList.contains("is-featured") && b && b.textContent.includes("Featured")); })()`), true, "Featured app card must render highlighted state and Featured badge");
    assert.equal(await cdp.eval(`document.querySelectorAll("[data-install-banner]").length`), 0, "Install banner must not appear on PC/desktop viewport");
    assert.equal(await cdp.eval(`(() => { const a = document.querySelector(".play-install-btn"); return a.getAttribute("target") === "_blank" && a.getAttribute("rel") === "noopener noreferrer" && !a.hasAttribute("download"); })()`), true, "External APK link must open in new tab safely");
    assert.equal(await cdp.eval(`(() => { const c = document.querySelector(".app-card"); const th = c.querySelector(".play-list-thumb"); return getComputedStyle(c).flexDirection === "row" && Math.round(th.getBoundingClientRect().width) === 64; })()`), true, "App cards must use compact 64px horizontal Play row layout");
    assert.equal(await cdp.eval(`document.querySelector(".auth-signin").hidden && getComputedStyle(document.querySelector(".auth-signin")).display === "none"`), true, "Sign in button must be hidden when signed in");
    assert.notEqual(await cdp.eval(`getComputedStyle(document.querySelector('a.nav-link[href="admin.html"]')).display`), "none");
    assert.equal(await cdp.eval(`document.documentElement.getAttribute("data-theme")`), "dark");
    await cdp.eval(`document.querySelector("[data-theme-toggle]").click()`);
    assert.equal(await cdp.eval(`document.documentElement.getAttribute("data-theme")`), "light");
    await cdp.eval(`document.querySelector('a.nav-link[href="admin.html"]').click()`);
    await waitFor(`location.pathname.endsWith("/admin.html") && Boolean(document.body) && document.body.getAttribute("data-page") === "admin"`, "admin nav redirect");

    // 4. Plugins page (plugins.html) shows approved plugin & featured hero + no tag-filter buttons + light persisted
    await go("/plugins.html", `document.querySelectorAll(".plugin-card").length === 1`);
    assert.equal(await cdp.eval(`document.querySelectorAll(".tag-filter, [data-tag-row]").length`), 0, "Tag filter buttons must not render on plugins page");
    assert.equal(await cdp.eval(`document.documentElement.getAttribute("data-theme")`), "light");
    assert.ok(await cdp.eval(`document.querySelector("[data-featured-track]").innerText.includes("Eclipse Master Pack")`));

    // 5. Plugin detail: non-admin user does NOT see Admin Console tab or Parameters, sees logo, submits review + report
    backend.setUser("user1");
    await go("/plugin.html?id=eclipse-masterpack", `Boolean(document.querySelector("[data-review-form]")) && !document.querySelector("[data-review-form]").hidden`);
    assert.equal(await cdp.eval(`document.querySelector('a.nav-link[href="admin.html"]').hidden`), true);
    assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('a.nav-link[href="admin.html"]')).display`), "none");
    assert.equal(await cdp.eval(`Boolean(document.querySelector(".params-preview"))`), false, "Parameters preview must not appear on plugin detail page");
    assert.ok(await cdp.eval(`Boolean(document.querySelector('.detail-shot img[src*="icon-192.png"]'))`), "Uploaded plugin logo should render on plugin detail page");
    await cdp.eval(`(() => { const f = document.querySelector("[data-review-form]"); f.querySelector("textarea").value = "Awesome pack!"; f.dispatchEvent(new Event("submit", { cancelable: true })); })()`);
    await waitFor(`document.querySelector("[data-review-message]").textContent.includes("Review saved")`, "review saved");
    await cdp.eval(`(() => { const f = document.querySelector("[data-report-form]"); f.querySelector("textarea").value = "Test report"; f.dispatchEvent(new Event("submit", { cancelable: true })); })()`);
    await waitFor(`document.querySelector("[data-report-message]").textContent.includes("Report sent")`, "report sent");

    // 6. Version update flow: user1 uploads v1.1.0 -> admin approves -> plugin.html shows v1.1.0
    await go("/upload.html?update=eclipse-masterpack", `document.querySelector("[data-update-banner]") && !document.querySelector("[data-update-banner]").hidden`);
    await cdp.eval(`(async () => {
      const buf = await fetch("${baseUrl}/__emp_v2.kfplug").then(r => r.arrayBuffer());
      const dt = new DataTransfer();
      dt.items.add(new File([buf], "EMP-v2.kfplug"));
      const inp = document.querySelector("[data-upload-file]");
      inp.files = dt.files;
      inp.dispatchEvent(new Event("change"));
    })()`);
    await waitFor(`!document.querySelector("[data-upload-submit]").disabled`, "v2 inspect");
    await cdp.eval(`document.querySelector("[data-upload-changelog]").value = "Multi-pass boost"; document.querySelector("[data-upload-submit]").click();`);
    await waitFor(`document.querySelector("[data-upload-status]").textContent.includes("Submitted for review")`, "v2 submit");

    backend.setUser("admin1");
    await go("/admin.html", `!document.querySelector("[data-admin-workspace]").hidden && document.querySelectorAll("button").length > 0`);
    await waitFor(`Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Approve version")`, "approve version btn");
    await cdp.eval(`Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Approve version").click()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Approved v1.1.0")`, "v2 approved");

    // 7. Reject flow: user1 uploads aether_cc.kfpack -> admin rejects -> my-uploads shows rejectReason
    backend.setUser("user1");
    await go("/upload.html", `!document.querySelector("[data-upload-form]").hidden`);
    const aetherPath = fs.existsSync(path.join(ROOT, "plugins", "aether_cc.kfpack"))
      ? "/plugins/aether_cc.kfpack"
      : "/files/kfpack/aether_cc-1.2.0.kfpack";
    await cdp.eval(`(async () => {
      const buf = await fetch("${baseUrl}${aetherPath}").then(r => r.arrayBuffer());
      const dt = new DataTransfer();
      dt.items.add(new File([buf], "aether_cc.kfpack"));
      const inp = document.querySelector("[data-upload-file]");
      inp.files = dt.files;
      inp.dispatchEvent(new Event("change"));
    })()`);
    await waitFor(`!document.querySelector("[data-upload-submit]").disabled`, "aether inspect");
    await cdp.eval(`document.querySelector("[data-upload-submit]").click()`);
    await waitFor(`document.querySelector("[data-upload-status]").textContent.includes("Submitted for review")`, "aether submit");

    backend.setUser("admin1");
    await go("/admin.html", `Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Reject")`);
    // Owner can reject without typing a reason
    await cdp.eval(`(() => {
      const card = Array.from(document.querySelectorAll(".admin-item")).find(c => /aether_cc|Aether CC/i.test(c.textContent));
      Array.from(card.querySelectorAll("button")).find(b => b.textContent === "Reject").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Rejected aether_cc")`, "owner blank reject");
    const rejectedButtons = await cdp.eval(`(() => {
      const card = Array.from(document.querySelectorAll(".admin-item.is-rejected-entry")).find(c => /aether_cc|Aether CC/i.test(c.textContent));
      if (!card) return [];
      return Array.from(card.querySelectorAll("button")).map(b => b.textContent.trim());
    })()`);
    assert(JSON.stringify(rejectedButtons) === JSON.stringify(["Recover", "Delete"]), "Rejected card must be red (.is-rejected-entry) and show only Recover and Delete: " + JSON.stringify(rejectedButtons));

    // Recover moves rejected listing back to Pending so it can be re-reviewed
    await cdp.eval(`(() => {
      const card = Array.from(document.querySelectorAll(".admin-item.is-rejected-entry")).find(c => /aether_cc|Aether CC/i.test(c.textContent));
      Array.from(card.querySelectorAll("button")).find(b => b.textContent === "Recover").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Recovered ")`, "admin recover");

    // Verify Reviews moderation plugin search filters the dropdown
    await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).find(b => b.textContent === "Reviews").click()`);
    await waitFor(`!!document.querySelector('input[placeholder*="Filter by plugin name"]')`, "reviews search input");
    const reviewsSearchCount = await cdp.eval(`(() => {
      const input = document.querySelector('input[placeholder*="Filter by plugin name"]');
      input.value = "aether";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const sel = document.querySelector("[data-admin-body] select");
      return sel ? Array.from(sel.options).filter(o => o.value).length : -1;
    })()`);
    assert(reviewsSearchCount === 1, "Reviews search should filter options to matching plugin, got: " + reviewsSearchCount);

    // Verify Owner Admins tab: add user1 as admin, confirm regular admin sees 7 tabs + must give reject reason, then remove user1
    await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).find(b => b.textContent === "Admins").click()`);
    await waitFor(`document.body.innerText.includes("Admin team (")`, "admins tab");
    await cdp.eval(`(() => {
      const row = Array.from(document.querySelectorAll(".admin-candidate-row")).find(r => r.textContent.includes("alice@example.com"));
      Array.from(row.querySelectorAll("button")).find(b => b.textContent === "Make admin").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("is now an admin.")`, "owner grant admin");
    backend.setUser("user1");
    await go("/admin.html", `!document.querySelector("[data-admin-workspace]").hidden && document.querySelectorAll("[data-admin-tabs] .filter-tab").length === 7 && Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Reject")`);
    // Verify regular admin cannot see Owner profile or email in Users tab
    await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).find(b => b.textContent === "Users").click()`);
    await waitFor(`document.querySelectorAll(".admin-item").length > 0`, "regular admin users tab");
    assert.equal(await cdp.eval(`document.body.innerText.includes("rynn@example.com") || document.body.innerText.includes("Rynn Admin")`), false, "Owner profile and email must stay hidden from non-owner admins");
    await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).find(b => b.textContent.startsWith("Review")).click()`);
    await waitFor(`Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Reject")`, "back to review tab");
    await cdp.eval(`(() => {
      const card = Array.from(document.querySelectorAll(".admin-item")).find(c => /aether_cc|Aether CC/i.test(c.textContent));
      Array.from(card.querySelectorAll("button")).find(b => b.textContent === "Reject").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Enter a rejection reason")`, "admin mandatory reason");
    await cdp.eval(`(() => {
      const card = Array.from(document.querySelectorAll(".admin-item")).find(c => /aether_cc|Aether CC/i.test(c.textContent));
      const reasonInput = card.querySelector('input[placeholder]');
      reasonInput.value = "Missing preview screenshot";
      Array.from(card.querySelectorAll("button")).find(b => b.textContent === "Reject").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Rejected aether_cc")`, "admin reject with reason");
    backend.setUser("admin1");
    await go("/admin.html", `document.querySelectorAll("[data-admin-tabs] .filter-tab").length === 8 && document.querySelectorAll(".admin-divider-head h2").length >= 2`);
    await cdp.eval(`Array.from(document.querySelectorAll("[data-admin-tabs] .filter-tab")).find(b => b.textContent === "Admins").click()`);
    await waitFor(`document.body.innerText.includes("Admin team (")`, "admins tab reload");
    assert.ok(await cdp.eval(`document.body.innerText.includes("Email: rynn@example.com") && document.body.innerText.includes("Email: alice@example.com")`), "Admin emails must appear in Admin team section");
    await cdp.eval(`(() => {
      window.confirm = () => true;
      const row = Array.from(document.querySelectorAll(".featured-row")).find(r => r.textContent.includes("alice@example.com"));
      Array.from(row.querySelectorAll("button")).find(b => b.textContent === "Remove admin").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Removed admin access")`, "owner remove admin");

    backend.setUser("user1");
    await go("/my-uploads.html", `document.querySelectorAll(".upload-item").length >= 2`);
    assert.equal(await cdp.eval(`(() => { const r = document.querySelector(".upload-row-main"); const th = r && r.querySelector(".play-list-thumb"); return Boolean(r && th && getComputedStyle(r).flexDirection === "row" && Math.round(th.getBoundingClientRect().width) === 64); })()`), true, "My Uploads cards must use compact 64px horizontal Play row layout");
    assert.ok(await cdp.eval(`document.body.innerText.includes("Missing preview screenshot")`), "Reject reason missing in my-uploads");
    assert.ok(await cdp.eval(`Array.from(document.querySelectorAll("button, a")).some(el => el.textContent.trim() === "Manage")`), "Manage button missing in my-uploads");
    assert.ok(await cdp.eval(`Array.from(document.querySelectorAll("button, a")).some(el => el.textContent.trim() === "Release new version")`), "Release new version link missing in my-uploads");
    // Edit EMP description & remove logo in Uploaded plugins -> Manage, then verify effect preview canvas renders on Plugins page
    await cdp.eval(`(() => {
      const card = Array.from(document.querySelectorAll(".upload-item")).find(c => c.innerText.includes("Eclipse Master Pack"));
      Array.from(card.querySelectorAll("button")).find(b => b.textContent.trim() === "Manage").click();
      const form = card.querySelector("form.upload-form");
      form.querySelector("textarea").value = "Updated creator description.";
      const rmLogo = Array.from(form.querySelectorAll("button")).find(b => b.textContent.trim() === "Remove current logo");
      if (rmLogo) rmLogo.click();
      form.querySelector('button[type="submit"]').click();
    })()`);
    await waitFor(`document.querySelector("[data-uploads-status]").textContent.includes("Saved changes")`, "creator manage save");
    await go("/plugins.html", `document.querySelectorAll(".plugin-card").length === 1`);
    assert.ok(await cdp.eval(`Boolean(document.querySelector(".plugin-shot canvas.effect-preview-canvas"))`), "Plugins without screenshot must render effect-based canvas artwork");
    await go("/my-uploads.html", `document.querySelectorAll(".upload-item").length >= 2`);
    // Delete rejected aether_cc from Uploaded plugins
    await cdp.eval(`(() => {
      window.confirm = () => true;
      const card = Array.from(document.querySelectorAll(".upload-item")).find(c => /aether_cc|Aether CC/i.test(c.innerText));
      Array.from(card.querySelectorAll("button")).find(b => b.textContent.trim() === "Delete").click();
    })()`);
    await waitFor(`document.querySelector("[data-uploads-status]").textContent.includes("Deleted ") && document.querySelectorAll(".upload-item").length === 1`, "creator delete plugin");

    // 8. Ban flow: admin bans user1 -> upload.html blocks user1
    backend.setUser("admin1");
    await go("/admin.html", `document.querySelectorAll("[data-admin-tabs] .filter-tab").length === 8 && document.querySelectorAll(".admin-divider-head h2").length >= 2`);
    await cdp.eval(`document.querySelectorAll("[data-admin-tabs] .filter-tab")[4].click()`);
    await waitFor(`document.querySelectorAll(".admin-item").length > 0 && document.body.innerText.includes("Alice Creator")`, "users tab loaded");
    await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll(".admin-item"));
      const alice = cards.find(c => c.innerText.includes("Alice Creator"));
      Array.from(alice.querySelectorAll("button")).find(b => b.textContent === "Ban user").click();
    })()`);
    await waitFor(`document.querySelector("[data-admin-status]").textContent.includes("Banned Alice Creator")`, "admin ban");

    backend.setUser("user1");
    await go("/upload.html", `!document.querySelector("[data-upload-gate]").hidden`);
    assert.ok(await cdp.eval(`document.querySelector("[data-upload-gate]").innerText.includes("suspended")`));

    // 9. 360px responsive + mobile install banner + zero-emoji sweep across every page
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    for (const p of ["/index.html", "/plugins.html", "/plugin.html?id=eclipse-masterpack", "/app.html?id=keyflaw", "/upload.html", "/my-uploads.html", "/admin.html"]) {
      await go(p, `true`);
      await new Promise((r) => setTimeout(r, p === "/index.html" ? 1050 : 150));
      if (p === "/index.html") {
        assert.equal(await cdp.eval(`Boolean(document.querySelector("[data-install-banner]"))`), true, "Install banner must display on mobile viewport");
      }
      const check = await cdp.eval(`({
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        hasEmoji: /[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]/u.test(document.body.innerText)
      })`);
      assert.equal(check.overflow, false, "360px overflow on " + p);
      assert.equal(check.hasEmoji, false, "Emoji detected on " + p);
    }

    assert.equal(errors.length, 0, "Uncaught exceptions: " + errors.join("; "));
    console.log("ALL PHASE 8 E2E CHECKS PASSED");
  } finally {
    if (cdp) cdp.close();
    edge.kill();
    await new Promise((r) => edge.once("exit", r));
    server.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
})();
