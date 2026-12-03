(function () {
  "use strict";

  if (!window.FIREBASE_CONFIG || !window.firebase) {
    return;
  }

  var app;
  try {
    app = firebase.apps && firebase.apps.length ? firebase.app() : firebase.initializeApp(window.FIREBASE_CONFIG);
  } catch (error) {
    return;
  }

  var db = firebase.firestore();
  var MAX_BYTES = 5 * 1024 * 1024;
  var DAILY_LIMIT = 3;
  var WORKER_URL = window.KEYFLAW_UPLOAD_URL || "https://keyflaw-upload.kagedrop.workers.dev";
  var page = document.body ? document.body.getAttribute("data-page") || "" : "";

  var state = {
    parsed: null,
    updateTarget: null,
    eligibility: {
      checked: false,
      banned: false,
      pending: null,
      usedToday: 0,
      remainingToday: DAILY_LIMIT
    },
    busy: false
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = text;
    }
    return node;
  }

  function clear(node) {
    if (node) {
      node.replaceChildren();
    }
  }

  function todayUtc() {
    return new Date().toISOString().slice(0, 10);
  }

  function safeUrl(value) {
    if (!value) {
      return "";
    }
    try {
      var parsed = new URL(String(value).trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch (error) {}
    return "";
  }

  function slugifyId(raw) {
    var clean = String(raw || "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "");
    if (!clean) {
      clean = "plugin-pkg";
    }
    if (!/^[a-z0-9]/.test(clean)) {
      clean = "p-" + clean;
    }
    if (clean.length < 3) {
      clean = (clean + "-pkg").slice(0, 64);
    }
    return clean.slice(0, 64);
  }

  function parseTags(raw) {
    var seen = {};
    var out = [];
    String(raw || "").split(",").forEach(function (part) {
      var tag = part.trim().toLowerCase().replace(/\s+/g, "-");
      if (!tag || seen[tag] || out.length >= 10) {
        return;
      }
      if (out.join("").length + tag.length > 200) {
        return;
      }
      seen[tag] = true;
      out.push(tag);
    });
    return out;
  }

  function formatBytes(bytes) {
    if (bytes >= 1048576) {
      return (bytes / 1048576).toFixed(2) + " MB";
    }
    return Math.max(1, Math.round(bytes / 1024)) + " KB";
  }

  function toDate(value) {
    if (!value) {
      return null;
    }
    if (typeof value.toDate === "function") {
      return value.toDate();
    }
    if (typeof value.seconds === "number") {
      return new Date(value.seconds * 1000);
    }
    var date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatDate(value) {
    var date = toDate(value);
    if (!date) {
      return "";
    }
    return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  function parseZip(buffer) {
    var bytes = new Uint8Array(buffer);
    var view = new DataView(buffer);
    var eocd = -1;
    var minOffset = Math.max(0, bytes.length - 65557);

    for (var i = bytes.length - 22; i >= minOffset; i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) {
      throw new Error("This file is not a valid ZIP package.");
    }

    var totalEntries = view.getUint16(eocd + 10, true);
    var cdOffset = view.getUint32(eocd + 16, true);
    var decoder = new TextDecoder("utf-8");
    var entries = Object.create(null);
    var offset = cdOffset;

    for (var idx = 0; idx < totalEntries; idx += 1) {
      if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) {
        throw new Error("The package directory looks corrupted.");
      }
      var flags = view.getUint16(offset + 8, true);
      if (flags & 1) {
        throw new Error("Encrypted packages are not supported.");
      }
      var method = view.getUint16(offset + 10, true);
      var compressedSize = view.getUint32(offset + 20, true);
      var nameLen = view.getUint16(offset + 28, true);
      var extraLen = view.getUint16(offset + 30, true);
      var commentLen = view.getUint16(offset + 32, true);
      var localHeaderOffset = view.getUint32(offset + 42, true);
      var rawName = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
      var name = rawName.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
      offset += 46 + nameLen + extraLen + commentLen;

      if (!name || name.endsWith("/")) {
        continue;
      }
      entries[name] = {
        name: name,
        method: method,
        compressedSize: compressedSize,
        localHeaderOffset: localHeaderOffset
      };
    }

    return {
      bytes: bytes,
      view: view,
      decoder: decoder,
      entries: entries
    };
  }

  function readZipEntryBytes(zip, entry) {
    var offset = entry.localHeaderOffset;
    if (offset + 30 > zip.bytes.length || zip.view.getUint32(offset, true) !== 0x04034b50) {
      throw new Error("Could not read " + entry.name + " from the archive.");
    }
    var nameLen = zip.view.getUint16(offset + 26, true);
    var extraLen = zip.view.getUint16(offset + 28, true);
    var start = offset + 30 + nameLen + extraLen;
    var end = start + entry.compressedSize;
    if (end > zip.bytes.length) {
      throw new Error("Archive entry " + entry.name + " is truncated.");
    }
    var payload = zip.bytes.subarray(start, end);

    if (entry.method === 0) {
      return Promise.resolve(payload);
    }
    if (entry.method === 8) {
      if (typeof DecompressionStream === "undefined") {
        return Promise.reject(new Error("This browser cannot decompress ZIP streams. Update your browser and try again."));
      }
      var stream = new Blob([payload]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Response(stream).arrayBuffer().then(function (buf) {
        return new Uint8Array(buf);
      });
    }
    return Promise.reject(new Error("Unsupported ZIP compression method (" + entry.method + ") in " + entry.name + "."));
  }

  function readZipJson(zip, name) {
    var entry = zip.entries[name];
    if (!entry) {
      return Promise.resolve(null);
    }
    return readZipEntryBytes(zip, entry).then(function (bytes) {
      var text = zip.decoder.decode(bytes).replace(/^\uFEFF/, "");
      try {
        return JSON.parse(text);
      } catch (error) {
        throw new Error(name + " is not valid JSON.");
      }
    });
  }

  function summarizeParams(effectName, effectDoc) {
    var list = Array.isArray(effectDoc.params) ? effectDoc.params
      : Array.isArray(effectDoc.parameters) ? effectDoc.parameters : [];
    if (!list.length) {
      return "";
    }
    var labels = list.slice(0, 8).map(function (param) {
      return String(param.label || param.key || param.id || "").trim();
    }).filter(Boolean);
    if (!labels.length) {
      return "";
    }
    var suffix = list.length > 8 ? " (+" + (list.length - 8) + " more)" : "";
    return effectName + ": " + labels.join(", ") + suffix;
  }

  function inspectPackage(file) {
    if (!file) {
      return Promise.reject(new Error("Choose a .kfpack or .kfplug file first."));
    }
    var lower = String(file.name || "").toLowerCase();
    var type = lower.endsWith(".kfplug") ? "kfplug" : lower.endsWith(".kfpack") ? "kfpack" : "";
    if (!type) {
      return Promise.reject(new Error("Only .kfpack and .kfplug files are accepted."));
    }
    if (file.size <= 0) {
      return Promise.reject(new Error("The selected file is empty."));
    }
    if (file.size > MAX_BYTES) {
      return Promise.reject(new Error("Package is too large (" + formatBytes(file.size) + "). Maximum allowed size is 5 MB."));
    }

    return file.arrayBuffer().then(function (buffer) {
      var zip = parseZip(buffer);
      var rootFile = type === "kfplug" ? "manifest.json" : "suite.json";
      return readZipJson(zip, rootFile).then(function (root) {
        if (!root || typeof root !== "object") {
          throw new Error("Missing " + rootFile + " at the archive root.");
        }

        var entryNames = Object.keys(zip.entries);
        var effectPaths = [];
        var seenPaths = Object.create(null);

        function addEffectPath(path) {
          if (zip.entries[path] && !seenPaths[path]) {
            seenPaths[path] = true;
            effectPaths.push(path);
          }
        }

        if (Array.isArray(root.effects)) {
          root.effects.forEach(function (effectId) {
            if (typeof effectId === "string" && effectId.trim()) {
              addEffectPath("effects/" + effectId.trim() + "/effect.json");
            }
          });
        }
        entryNames.forEach(function (name) {
          if (/^effects\/[^/]+\/effect\.json$/i.test(name)) {
            addEffectPath(name);
          }
        });
        if (type === "kfpack") {
          addEffectPath("effect.json");
        }

        return Promise.all(effectPaths.slice(0, 100).map(function (path) {
          return readZipJson(zip, path).then(function (doc) {
            return { path: path, doc: doc };
          });
        })).then(function (loadedEffects) {
          var effectNames = [];
          var seenEffects = Object.create(null);
          var paramLines = [];
          var categories = [];

          if (typeof root.category === "string" && root.category.trim()) {
            categories.push(root.category.trim());
          }

          loadedEffects.forEach(function (item) {
            if (!item.doc) {
              return;
            }
            var label = String(item.doc.name || item.doc.id || "").trim();
            if (label && !seenEffects[label] && effectNames.length < 100) {
              seenEffects[label] = true;
              effectNames.push(label);
            }
            if (typeof item.doc.category === "string" && item.doc.category.trim()) {
              categories.push(item.doc.category.trim());
            }
            var summary = summarizeParams(label || "Effect", item.doc);
            if (summary && paramLines.length < 12) {
              paramLines.push(summary);
            }
          });

          if (!effectNames.length && Array.isArray(root.effects)) {
            root.effects.slice(0, 100).forEach(function (id) {
              var clean = String(id || "").trim();
              if (clean && !seenEffects[clean]) {
                seenEffects[clean] = true;
                effectNames.push(clean);
              }
            });
          }

          var baseFile = file.name.replace(/\.(kfpack|kfplug)$/i, "");
          var rawName = String(root.name || baseFile || "Untitled plugin").trim().slice(0, 100);
          var rawVersion = String(root.version || "1.0.0").trim().slice(0, 40);
          var parsedCode = Number(root.versionCode);
          var versionCode = Number.isFinite(parsedCode) && parsedCode >= 0 ? Math.floor(parsedCode) : 1;
          var paramsPreview = paramLines.join("\n").slice(0, 1000);
          var tags = parseTags(categories.join(","));

          return {
            file: file,
            type: type,
            pluginId: slugifyId(root.id || rawName || baseFile),
            name: rawName,
            author: String(root.author || "").trim().slice(0, 80),
            description: String(root.description || "").trim().slice(0, 2000),
            version: rawVersion,
            versionCode: versionCode,
            tags: tags,
            effects: effectNames,
            paramsPreview: paramsPreview,
            fileSize: file.size,
            entryCount: entryNames.length
          };
        });
      });
    });
  }

  function setStatus(selector, text, tone) {
    var node = document.querySelector(selector);
    if (!node) {
      return;
    }
    node.textContent = text || "";
    node.classList.remove("is-error", "is-success");
    if (tone === "error") {
      node.classList.add("is-error");
    } else if (tone === "success") {
      node.classList.add("is-success");
    }
  }

  function checkEligibility(user) {
    if (!user) {
      state.eligibility = {
        checked: true,
        banned: false,
        pending: null,
        usedToday: 0,
        remainingToday: DAILY_LIMIT
      };
      return Promise.resolve(state.eligibility);
    }

    return Promise.all([
      db.collection("users").doc(user.uid).get(),
      db.collection("pendingUploads").doc(user.uid).get()
    ]).then(function (results) {
      var userSnap = results[0];
      var pendingSnap = results[1];
      var profile = userSnap.exists ? userSnap.data() : {};
      var today = todayUtc();
      var rawCount = typeof profile.uploadCountToday === "number" ? profile.uploadCountToday : 0;
      var sameDay = profile.lastUploadDay === today;
      var effectiveCount = sameDay ? rawCount : 0;
      var blockedByRuleCount = rawCount >= DAILY_LIMIT;
      var remaining = blockedByRuleCount ? 0 : Math.max(0, DAILY_LIMIT - effectiveCount);

      state.eligibility = {
        checked: true,
        banned: Boolean(profile.banned),
        pending: pendingSnap.exists ? pendingSnap.data() : null,
        usedToday: rawCount,
        remainingToday: remaining
      };
      return state.eligibility;
    });
  }

  function renderUploadGate() {
    var banner = document.querySelector("[data-upload-gate]");
    var form = document.querySelector("[data-upload-form]");
    var quotaChip = document.querySelector("[data-quota-chip]");
    var submitBtn = document.querySelector("[data-upload-submit]");
    var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
    var signedIn = Boolean(current && current.user);

    if (quotaChip) {
      quotaChip.hidden = !signedIn;
      if (signedIn) {
        quotaChip.textContent = state.eligibility.remainingToday + " of " + DAILY_LIMIT + " uploads left today";
      }
    }

    if (!banner || !form) {
      return;
    }
    clear(banner);
    banner.hidden = true;
    banner.classList.remove("is-danger", "is-warn");

    if (!signedIn) {
      form.hidden = true;
      return;
    }

    form.hidden = false;
    var blockedReason = "";
    if (state.eligibility.banned) {
      blockedReason = "This account is suspended from uploading, rating, and reporting.";
      banner.classList.add("is-danger");
    } else if (state.eligibility.pending) {
      blockedReason = "You already have a package in review (" + (state.eligibility.pending.pluginId || "pending") + "). Wait for review before submitting another.";
      banner.classList.add("is-warn");
    } else if (state.eligibility.remainingToday <= 0) {
      blockedReason = "Daily upload limit reached (3 per day). Try again tomorrow UTC.";
      banner.classList.add("is-warn");
    }

    if (blockedReason) {
      banner.hidden = false;
      banner.appendChild(el("p", null, blockedReason));
      if (state.eligibility.pending) {
        var link = el("a", "btn btn-ghost btn-small", "View pending submission");
        link.href = "my-uploads.html";
        banner.appendChild(link);
      }
    }

    if (submitBtn) {
      submitBtn.disabled = state.busy || Boolean(blockedReason) || !state.parsed;
    }
  }

  function renderPreview(parsed) {
    var box = document.querySelector("[data-package-preview]");
    var nameInput = document.querySelector("[data-upload-name]");
    var authorInput = document.querySelector("[data-upload-author]");
    var versionInput = document.querySelector("[data-upload-version]");
    var descInput = document.querySelector("[data-upload-description]");
    var tagsInput = document.querySelector("[data-upload-tags]");
    var idChip = document.querySelector("[data-preview-id]");
    var typeChip = document.querySelector("[data-preview-type]");
    var sizeChip = document.querySelector("[data-preview-size]");
    var effectsHost = document.querySelector("[data-preview-effects]");
    var paramsHost = document.querySelector("[data-preview-params]");
    var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;

    if (!box) {
      return;
    }

    if (!parsed) {
      box.hidden = true;
      return;
    }

    box.hidden = false;
    var target = state.updateTarget;
    if (idChip) {
      idChip.textContent = "id: " + (target ? target.id : parsed.pluginId);
    }
    if (typeChip) {
      typeChip.textContent = "." + parsed.type;
    }
    if (sizeChip) {
      sizeChip.textContent = formatBytes(parsed.fileSize);
    }

    if (nameInput) {
      nameInput.value = target ? target.name : parsed.name;
      nameInput.readOnly = Boolean(target);
    }
    if (authorInput) {
      var fallbackAuthor = current && current.user ? (current.user.displayName || "Keyflaw creator") : "";
      authorInput.value = target ? target.author : (parsed.author || fallbackAuthor);
      authorInput.readOnly = Boolean(target);
    }
    if (versionInput) {
      versionInput.value = parsed.version;
    }
    if (descInput && !target) {
      descInput.value = parsed.description;
    }
    if (tagsInput && !target) {
      tagsInput.value = parsed.tags.join(", ");
    }

    if (effectsHost) {
      clear(effectsHost);
      if (!parsed.effects.length) {
        effectsHost.appendChild(el("span", "hint", "No individual effects listed in metadata."));
      } else {
        parsed.effects.slice(0, 12).forEach(function (name) {
          effectsHost.appendChild(el("span", "chip chip-small", name));
        });
        if (parsed.effects.length > 12) {
          effectsHost.appendChild(el("span", "chip chip-small", "+" + (parsed.effects.length - 12) + " more"));
        }
      }
    }

    if (paramsHost) {
      paramsHost.textContent = parsed.paramsPreview || "No parameters declared.";
    }
  }

  function sendToWorker(file, payload, idToken, onProgress) {
    return new Promise(function (resolve, reject) {
      var formData = new FormData();
      formData.append("file", file);
      formData.append("pluginId", payload.pluginId);
      formData.append("type", payload.type);
      formData.append("version", payload.version);
      formData.append("mode", payload.mode);
      formData.append("metadata", JSON.stringify(payload));

      var xhr = new XMLHttpRequest();
      xhr.open("POST", WORKER_URL, true);
      xhr.setRequestHeader("Authorization", "Bearer " + idToken);

      xhr.upload.onprogress = function (event) {
        if (event.lengthComputable && typeof onProgress === "function") {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };

      xhr.onload = function () {
        var json = {};
        try {
          json = JSON.parse(xhr.responseText || "{}");
        } catch (error) {}

        if (xhr.status >= 200 && xhr.status < 300 && json.ok !== false) {
          resolve(json);
          return;
        }
        var message = json.error || json.message || "Upload server rejected the package (HTTP " + xhr.status + ").";
        reject(new Error(message));
      };

      xhr.onerror = function () {
        reject(new Error("Could not reach the upload server. Check your connection and try again."));
      };

      xhr.send(formData);
    });
  }

  function uploadLogoToWorker(file, name, idToken) {
    var formData = new FormData();
    formData.append("file", file);
    formData.append("name", slugifyId(name || "plugin-logo"));
    return fetch(WORKER_URL + "/upload-logo", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + idToken
      },
      body: formData
    }).then(function (res) {
      return res.json().catch(function () {
        return {};
      }).then(function (json) {
        if (!res.ok || json.ok === false) {
          throw new Error(json.error || "Logo upload failed (HTTP " + res.status + ").");
        }
        return json.url || "";
      });
    });
  }

  function managePluginViaWorker(payload, idToken) {
    return fetch(WORKER_URL + "/plugin/manage", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + idToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().catch(function () {
        return {};
      }).then(function (json) {
        if (!res.ok || json.ok === false) {
          throw new Error(json.error || "Action failed (HTTP " + res.status + ").");
        }
        try {
          localStorage.removeItem("keyflaw-catalog-v1");
        } catch (e) {}
        return json;
      });
    });
  }

  function commitSubmission(user, payload, fileRepoPath) {
    var batch = db.batch();
    var now = firebase.firestore.FieldValue.serverTimestamp();
    var pendingRef = db.collection("pendingUploads").doc(user.uid);

    batch.set(pendingRef, {
      pluginId: payload.pluginId,
      type: payload.type,
      at: now
    });

    if (payload.mode === "version") {
      var versionDocId = slugifyId("v-" + payload.version + "-" + payload.versionCode);
      var versionRef = db.collection("plugins").doc(payload.pluginId).collection("versions").doc(versionDocId);
      batch.set(versionRef, {
        version: payload.version,
        versionCode: payload.versionCode,
        changelog: payload.changelog,
        fileRepoPath: fileRepoPath,
        submittedAt: now,
        status: "pending"
      });
    } else {
      var pluginRef = db.collection("plugins").doc(payload.pluginId);
      batch.set(pluginRef, {
        type: payload.type,
        name: payload.name,
        author: payload.author,
        description: payload.description,
        tags: payload.tags,
        screenshotURL: payload.screenshotURL,
        version: payload.version,
        versionCode: payload.versionCode,
        effects: payload.effects,
        paramsPreview: payload.paramsPreview,
        status: "pending",
        rejectReason: "",
        uploaderUid: user.uid,
        uploaderName: user.displayName || user.email || "Keyflaw creator",
        fileRepoPath: fileRepoPath,
        fileSize: payload.fileSize,
        downloadCount: 0,
        featured: false,
        ratingAvg: 0,
        ratingCount: 0,
        submittedAt: now,
        reviewedAt: null
      });
    }

    return batch.commit();
  }

  function ensurePluginSlotAvailable(pluginId) {
    return db.collection("plugins").doc(pluginId).get().then(function (snapshot) {
      if (snapshot.exists) {
        var existing = snapshot.data() || {};
        if (existing.status === "approved") {
          throw new Error("A listing with ID '" + pluginId + "' already exists. Open My Uploads to publish a new version.");
        }
        throw new Error("A listing with ID '" + pluginId + "' already exists (" + (existing.status || "pending") + "). Change the package ID before submitting again.");
      }
    }).catch(function (error) {
      if (error && error.code === "permission-denied") {
        throw new Error("A plugin with ID '" + pluginId + "' is already in review.");
      }
      throw error;
    });
  }

  function initUploadPage() {
    var fileInput = document.querySelector("[data-upload-file]");
    var dropZone = document.querySelector("[data-upload-dropzone]");
    var form = document.querySelector("[data-upload-form]");
    var progressWrap = document.querySelector("[data-upload-progress]");
    var progressBar = document.querySelector("[data-upload-progress-bar]");
    var updateBanner = document.querySelector("[data-update-banner]");
    var changelogWrap = document.querySelector("[data-changelog-wrap]");
    var metadataFields = document.querySelector("[data-metadata-fields]");
    var params = new URLSearchParams(window.location.search);
    var updateId = (params.get("update") || "").trim();

    function handleFile(file) {
      state.parsed = null;
      renderPreview(null);
      setStatus("[data-upload-status]", "", "");
      if (!file) {
        renderUploadGate();
        return;
      }

      setStatus("[data-upload-status]", "Inspecting package metadata...", "");
      inspectPackage(file).then(function (parsed) {
        if (state.updateTarget) {
          if (parsed.type !== state.updateTarget.type) {
            throw new Error("Version updates must stay ." + state.updateTarget.type + ".");
          }
          if (parsed.version === state.updateTarget.version && parsed.versionCode <= state.updateTarget.versionCode) {
            throw new Error("New package version must be higher than v" + state.updateTarget.version + ".");
          }
        }
        state.parsed = parsed;
        renderPreview(parsed);
        setStatus("[data-upload-status]", "Package verified (" + parsed.effects.length + " effects found). Review details below and submit.", "success");
        renderUploadGate();
      }).catch(function (error) {
        state.parsed = null;
        renderPreview(null);
        setStatus("[data-upload-status]", error.message || "Could not read this package.", "error");
        renderUploadGate();
      });
    }

    if (fileInput) {
      fileInput.addEventListener("change", function () {
        handleFile(fileInput.files && fileInput.files[0]);
      });
    }

    if (dropZone && fileInput) {
      dropZone.addEventListener("dragover", function (event) {
        event.preventDefault();
        dropZone.classList.add("is-dragover");
      });
      dropZone.addEventListener("dragleave", function () {
        dropZone.classList.remove("is-dragover");
      });
      dropZone.addEventListener("drop", function (event) {
        event.preventDefault();
        dropZone.classList.remove("is-dragover");
        var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
        if (file) {
          handleFile(file);
        }
      });
    }

    function loadUpdateTarget(user) {
      if (!updateId || !user) {
        state.updateTarget = null;
        if (updateBanner) {
          updateBanner.hidden = true;
        }
        if (changelogWrap) {
          changelogWrap.hidden = true;
        }
        if (metadataFields) {
          metadataFields.hidden = false;
        }
        return Promise.resolve();
      }

      return db.collection("plugins").doc(updateId).get().then(function (snapshot) {
        if (!snapshot.exists) {
          throw new Error("Listing not found.");
        }
        var data = snapshot.data();
        if (data.uploaderUid !== user.uid) {
          throw new Error("You can only publish updates for your own listings.");
        }
        if (data.status !== "approved") {
          throw new Error("Only approved plugins can receive version updates.");
        }
        state.updateTarget = Object.assign({ id: snapshot.id }, data);
        if (updateBanner) {
          updateBanner.hidden = false;
          updateBanner.textContent = "Publishing a new version of " + data.name + " (currently v" + data.version + "). The existing version stays live while this update is reviewed.";
        }
        if (changelogWrap) {
          changelogWrap.hidden = false;
        }
        if (metadataFields) {
          metadataFields.hidden = true;
        }
      }).catch(function (error) {
        state.updateTarget = null;
        setStatus("[data-upload-status]", error.message || "Could not load the listing to update.", "error");
      });
    }

    var logoInput = document.querySelector("[data-upload-logo]");
    var logoPreview = document.querySelector("[data-upload-logo-preview]");
    var logoClearBtn = document.querySelector("[data-upload-logo-clear]");
    var logoObjectUrl = "";

    function clearLogoSelection() {
      if (logoInput) {
        logoInput.value = "";
      }
      if (logoObjectUrl) {
        try { URL.revokeObjectURL(logoObjectUrl); } catch (e) {}
        logoObjectUrl = "";
      }
      if (logoPreview) {
        logoPreview.hidden = true;
        logoPreview.removeAttribute("src");
      }
      if (logoClearBtn) {
        logoClearBtn.hidden = true;
      }
    }

    if (logoInput) {
      logoInput.addEventListener("change", function () {
        var imgFile = logoInput.files && logoInput.files[0];
        if (!imgFile) {
          clearLogoSelection();
          return;
        }
        if (!/\.(png|jpe?g)$/i.test(imgFile.name || "")) {
          clearLogoSelection();
          setStatus("[data-upload-status]", "Plugin logo must be a .png or .jpg image.", "error");
          return;
        }
        if (imgFile.size > 2 * 1024 * 1024) {
          clearLogoSelection();
          setStatus("[data-upload-status]", "Plugin logo must be 2 MB or smaller.", "error");
          return;
        }
        if (logoObjectUrl) {
          try { URL.revokeObjectURL(logoObjectUrl); } catch (e) {}
        }
        logoObjectUrl = URL.createObjectURL(imgFile);
        if (logoPreview) {
          logoPreview.src = logoObjectUrl;
          logoPreview.hidden = false;
        }
        if (logoClearBtn) {
          logoClearBtn.hidden = false;
        }
      });
    }
    if (logoClearBtn) {
      logoClearBtn.addEventListener("click", clearLogoSelection);
    }

    var successModal = document.querySelector("[data-upload-success-modal]");
    var successSummary = document.querySelector("[data-upload-success-summary]");
    var successCloseBtn = document.querySelector("[data-upload-success-close]");
    if (successCloseBtn && successModal) {
      successCloseBtn.addEventListener("click", function () {
        successModal.hidden = true;
      });
      successModal.addEventListener("click", function (event) {
        if (event.target === successModal) {
          successModal.hidden = true;
        }
      });
    }

    if (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (state.busy || !state.parsed) {
          return;
        }

        var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
        if (!current || !current.user) {
          setStatus("[data-upload-status]", "Sign in with Google before submitting.", "error");
          return;
        }

        var name = (form.querySelector("[data-upload-name]").value || "").trim();
        var author = (form.querySelector("[data-upload-author]").value || "").trim();
        var version = (form.querySelector("[data-upload-version]").value || "").trim();
        var description = (form.querySelector("[data-upload-description]").value || "").trim();
        var tags = parseTags(form.querySelector("[data-upload-tags]").value || "");
        var logoFile = !state.updateTarget && logoInput && logoInput.files ? logoInput.files[0] : null;
        var changelog = (form.querySelector("[data-upload-changelog]").value || "").trim().slice(0, 2000);

        if (!state.updateTarget) {
          if (!name || name.length > 100) {
            setStatus("[data-upload-status]", "Enter a package name (1 to 100 characters).", "error");
            return;
          }
          if (!author || author.length > 80) {
            setStatus("[data-upload-status]", "Enter an author name (1 to 80 characters).", "error");
            return;
          }
          if (logoFile && !/\.(png|jpe?g)$/i.test(logoFile.name || "")) {
            setStatus("[data-upload-status]", "Plugin logo must be a .png or .jpg image.", "error");
            return;
          }
          if (logoFile && logoFile.size > 2 * 1024 * 1024) {
            setStatus("[data-upload-status]", "Plugin logo must be 2 MB or smaller.", "error");
            return;
          }
        }
        if (!version || version.length > 40) {
          setStatus("[data-upload-status]", "Enter a valid version string (1 to 40 characters).", "error");
          return;
        }

        var targetId = state.updateTarget ? state.updateTarget.id : state.parsed.pluginId;
        var payload = {
          mode: state.updateTarget ? "version" : "new",
          pluginId: targetId,
          type: state.parsed.type,
          name: name,
          author: author,
          description: description.slice(0, 2000),
          tags: tags,
          screenshotURL: "",
          version: version,
          versionCode: state.parsed.versionCode,
          effects: state.parsed.effects,
          paramsPreview: state.parsed.paramsPreview,
          fileSize: state.parsed.fileSize,
          changelog: changelog
        };

        state.busy = true;
        renderUploadGate();
        if (progressWrap) {
          progressWrap.hidden = false;
        }
        if (progressBar) {
          progressBar.style.width = "0%";
        }
        setStatus("[data-upload-status]", "Checking account limits...", "");

        var authToken = "";
        checkEligibility(current.user).then(function (elig) {
          if (elig.banned) {
            throw new Error("This account is suspended from uploading.");
          }
          if (elig.pending) {
            throw new Error("You already have a submission waiting for review.");
          }
          if (elig.remainingToday <= 0) {
            throw new Error("Daily upload limit reached (3 per day).");
          }
          return payload.mode === "new" ? ensurePluginSlotAvailable(payload.pluginId) : Promise.resolve();
        }).then(function () {
          return current.user.getIdToken();
        }).then(function (token) {
          authToken = token;
          if (logoFile) {
            setStatus("[data-upload-status]", "Uploading plugin logo...", "");
            return uploadLogoToWorker(logoFile, payload.pluginId, authToken).then(function (logoUrl) {
              payload.screenshotURL = logoUrl.slice(0, 500);
            });
          }
          return null;
        }).then(function () {
          setStatus("[data-upload-status]", "Uploading package...", "");
          return sendToWorker(state.parsed.file, payload, authToken, function (pct) {
            if (progressBar) {
              progressBar.style.width = pct + "%";
            }
          });
        }).then(function (result) {
          var path = (result && result.fileRepoPath) || ("files/" + payload.type + "/" + payload.pluginId + "-" + payload.version + "." + payload.type);
          if (result && result.firestoreCommitted) {
            return null;
          }
          setStatus("[data-upload-status]", "Recording submission in review queue...", "");
          return commitSubmission(current.user, payload, path);
        }).then(function () {
          var submittedTitle = (payload.name || payload.pluginId) + " v" + payload.version;
          state.parsed = null;
          form.reset();
          clearLogoSelection();
          renderPreview(null);
          setStatus("[data-upload-status]", "Submitted for review. Track status in Uploaded plugins.", "success");
          if (successSummary) {
            successSummary.textContent = submittedTitle + " has been submitted for admin review. You can manage it in Uploaded plugins.";
          }
          if (successModal) {
            successModal.hidden = false;
          }
          return checkEligibility(current.user);
        }).catch(function (error) {
          setStatus("[data-upload-status]", error.message || "Upload could not complete.", "error");
        }).finally(function () {
          state.busy = false;
          if (progressWrap) {
            progressWrap.hidden = true;
          }
          renderUploadGate();
        });
      });
    }

    function sync() {
      var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
      var user = current && current.user ? current.user : null;
      Promise.all([
        checkEligibility(user),
        loadUpdateTarget(user)
      ]).then(function () {
        renderUploadGate();
        if (state.parsed) {
          renderPreview(state.parsed);
        }
      });
    }

    document.addEventListener("keyflaw:auth", sync);
    sync();
  }

  function statusChipClass(status) {
    if (status === "approved") {
      return "chip chip-status-approved";
    }
    if (status === "rejected") {
      return "chip chip-status-rejected";
    }
    return "chip chip-status-pending";
  }

  function renderSubmissionCard(item, user, reloadList) {
    var card = el("article", "card upload-item");
    var rowMain = el("div", "upload-row-main");

    var thumb = el("div", "app-icon play-list-thumb");
    if (item.screenshotURL) {
      var logoThumb = el("img");
      logoThumb.src = safeUrl(item.screenshotURL);
      logoThumb.alt = "";
      logoThumb.loading = "lazy";
      logoThumb.referrerPolicy = "no-referrer";
      thumb.appendChild(logoThumb);
    } else {
      thumb.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>';
    }
    rowMain.appendChild(thumb);

    var body = el("div", "play-list-body");
    var titleRow = el("div", "play-list-title-row");
    var titleNode = el("h3", "play-list-title", item.name || item.id);
    titleRow.appendChild(titleNode);
    titleRow.appendChild(el("span", statusChipClass(item.status) + " play-meta-pill upload-status-pill", item.status || "pending"));
    body.appendChild(titleRow);

    if (item.description) {
      body.appendChild(el("p", "play-list-desc", item.description));
    }

    var meta = el("div", "play-list-meta");
    meta.appendChild(el("span", "play-meta-pill", item.type || "kfpack"));
    meta.appendChild(el("span", "play-meta-pill", "v" + (item.version || "1.0.0")));
    if (item.submittedAt) {
      meta.appendChild(el("span", "play-meta-text", formatDate(item.submittedAt)));
    }
    body.appendChild(meta);

    var actions = el("div", "upload-row-actions");
    var manageBtn = el("button", "btn btn-ghost btn-compact", "Manage");
    manageBtn.type = "button";
    actions.appendChild(manageBtn);

    var versionsBtn = el("button", "btn btn-ghost btn-compact", "Versions");
    versionsBtn.type = "button";
    versionsBtn.hidden = true;
    actions.appendChild(versionsBtn);

    if (item.status === "approved") {
      var viewLink = el("a", "btn btn-ghost btn-compact", "View in store");
      viewLink.href = "plugin.html?id=" + encodeURIComponent(item.id);
      actions.appendChild(viewLink);

      var updateLink = el("a", "btn btn-primary btn-compact", "Release new version");
      updateLink.href = "upload.html?update=" + encodeURIComponent(item.id);
      if (state.eligibility.pending || state.eligibility.banned || state.eligibility.remainingToday <= 0) {
        updateLink.setAttribute("aria-disabled", "true");
        updateLink.classList.add("is-disabled");
      }
      actions.appendChild(updateLink);
    } else if (item.status === "rejected" && !state.eligibility.pending && !state.eligibility.banned && state.eligibility.remainingToday > 0) {
      var retryLink = el("a", "btn btn-primary btn-compact", "Submit updated package");
      retryLink.href = "upload.html";
      actions.appendChild(retryLink);
    }

    var deleteBtn = el("button", "btn btn-ghost btn-compact btn-danger-outline", "Delete");
    deleteBtn.type = "button";
    deleteBtn.addEventListener("click", function () {
      if (!window.confirm("Delete " + (item.name || item.id) + " permanently? This removes its package file from the store.")) {
        return;
      }
      deleteBtn.disabled = true;
      setStatus("[data-uploads-status]", "Deleting " + (item.name || item.id) + "...", "");
      user.getIdToken().then(function (token) {
        return managePluginViaWorker({ action: "delete", pluginId: item.id }, token);
      }).then(function () {
        setStatus("[data-uploads-status]", "Deleted " + (item.name || item.id) + ".", "success");
        reloadList();
      }).catch(function (error) {
        deleteBtn.disabled = false;
        setStatus("[data-uploads-status]", error && error.message ? error.message : "Could not delete plugin.", "error");
      });
    });
    actions.appendChild(deleteBtn);
    body.appendChild(actions);

    rowMain.appendChild(body);
    card.appendChild(rowMain);

    if (item.status === "rejected" && item.rejectReason) {
      var reason = el("div", "notice-box is-danger upload-reject-note");
      reason.appendChild(el("strong", null, "Rejection reason: "));
      reason.appendChild(document.createTextNode(item.rejectReason));
      card.appendChild(reason);
    }

    var versionsHost = el("div", "upload-versions upload-drawer");
    versionsHost.hidden = true;

    var editForm = el("form", "upload-form upload-drawer");
    editForm.hidden = true;

    function syncExpanded() {
      card.classList.toggle("is-expanded", !editForm.hidden || !versionsHost.hidden);
    }

    var editFields = el("div", "upload-fields");

    var nameField = el("label", "field");
    nameField.appendChild(el("span", null, "Plugin name"));
    var nameInput = el("input", "input");
    nameInput.maxLength = 100;
    nameInput.value = item.name || "";
    nameField.appendChild(nameInput);
    editFields.appendChild(nameField);

    var tagsField = el("label", "field");
    tagsField.appendChild(el("span", null, "Tags (comma-separated)"));
    var tagsInput = el("input", "input");
    tagsInput.value = Array.isArray(item.tags) ? item.tags.join(", ") : "";
    tagsField.appendChild(tagsInput);
    editFields.appendChild(tagsField);

    var descField = el("label", "field upload-field-wide");
    descField.appendChild(el("span", null, "Description"));
    var descInput = el("textarea", "textarea");
    descInput.rows = 3;
    descInput.maxLength = 2000;
    descInput.value = item.description || "";
    descField.appendChild(descInput);
    editFields.appendChild(descField);

    var logoField = el("div", "field upload-field-wide");
    logoField.appendChild(el("span", null, "Plugin logo (.png or .jpg, optional)"));
    var logoPicker = el("div", "plugin-logo-picker");
    var editLogoInput = el("input", "input");
    editLogoInput.type = "file";
    editLogoInput.accept = ".png,.jpg,.jpeg";
    var keepCurrentLogo = Boolean(item.screenshotURL);
    var clearLogoBtn = el("button", "btn btn-ghost btn-small", "Remove current logo");
    clearLogoBtn.type = "button";
    clearLogoBtn.hidden = !keepCurrentLogo;
    clearLogoBtn.addEventListener("click", function () {
      editLogoInput.value = "";
      keepCurrentLogo = false;
      clearLogoBtn.hidden = true;
    });
    editLogoInput.addEventListener("change", function () {
      var f = editLogoInput.files && editLogoInput.files[0];
      if (f) {
        keepCurrentLogo = false;
        clearLogoBtn.hidden = false;
      }
    });
    logoPicker.appendChild(editLogoInput);
    logoPicker.appendChild(clearLogoBtn);
    logoField.appendChild(logoPicker);
    editFields.appendChild(logoField);
    editForm.appendChild(editFields);

    var editActions = el("div", "plugin-actions");
    var saveBtn = el("button", "btn btn-primary btn-small", "Save changes");
    saveBtn.type = "submit";
    var cancelBtn = el("button", "btn btn-ghost btn-small", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", function () {
      editForm.hidden = true;
      syncExpanded();
    });
    editActions.appendChild(saveBtn);
    editActions.appendChild(cancelBtn);
    editForm.appendChild(editActions);

    manageBtn.addEventListener("click", function () {
      editForm.hidden = !editForm.hidden;
      if (!editForm.hidden) {
        versionsHost.hidden = true;
      }
      syncExpanded();
    });

    versionsBtn.addEventListener("click", function () {
      versionsHost.hidden = !versionsHost.hidden;
      if (!versionsHost.hidden) {
        editForm.hidden = true;
      }
      syncExpanded();
    });

    editForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var nextName = nameInput.value.trim();
      if (!nextName || nextName.length > 100) {
        setStatus("[data-uploads-status]", "Plugin name must be 1 to 100 characters.", "error");
        return;
      }
      var imgFile = editLogoInput.files && editLogoInput.files[0];
      if (imgFile && !/\.(png|jpe?g)$/i.test(imgFile.name || "")) {
        setStatus("[data-uploads-status]", "Plugin logo must be a .png or .jpg image.", "error");
        return;
      }
      if (imgFile && imgFile.size > 2 * 1024 * 1024) {
        setStatus("[data-uploads-status]", "Plugin logo must be 2 MB or smaller.", "error");
        return;
      }

      saveBtn.disabled = true;
      setStatus("[data-uploads-status]", "Saving plugin changes...", "");
      var authToken = "";
      user.getIdToken().then(function (token) {
        authToken = token;
        if (imgFile) {
          setStatus("[data-uploads-status]", "Uploading new logo...", "");
          return uploadLogoToWorker(imgFile, item.id, authToken);
        }
        return keepCurrentLogo ? (item.screenshotURL || "") : "";
      }).then(function (nextLogoUrl) {
        return managePluginViaWorker({
          action: "edit",
          pluginId: item.id,
          name: nextName,
          description: descInput.value.trim(),
          tags: parseTags(tagsInput.value),
          screenshotURL: nextLogoUrl || ""
        }, authToken);
      }).then(function () {
        setStatus("[data-uploads-status]", "Saved changes for " + nextName + ".", "success");
        reloadList();
      }).catch(function (error) {
        saveBtn.disabled = false;
        setStatus("[data-uploads-status]", error && error.message ? error.message : "Could not save changes.", "error");
      });
    });

    card.appendChild(versionsHost);
    card.appendChild(editForm);

    db.collection("plugins").doc(item.id).collection("versions").get().then(function (snap) {
      if (snap.empty) {
        return;
      }
      var list = snap.docs.map(function (docSnap) {
        return Object.assign({ id: docSnap.id }, docSnap.data());
      }).sort(function (a, b) {
        return (b.versionCode || 0) - (a.versionCode || 0);
      });
      versionsBtn.textContent = "Versions (" + list.length + ")";
      versionsBtn.hidden = false;
      versionsHost.appendChild(el("p", "hint", "Version submissions"));
      list.forEach(function (v) {
        var row = el("div", "upload-version-row");
        row.appendChild(el("strong", null, "v" + (v.version || "1.0.0")));
        row.appendChild(el("span", statusChipClass(v.status) + " chip-small", v.status || "pending"));
        if (v.changelog) {
          row.appendChild(el("span", "hint", v.changelog));
        }
        versionsHost.appendChild(row);
      });
    }).catch(function () {});

    return card;
  }

  function initMyUploadsPage() {
    var listHost = document.querySelector("[data-uploads-list]");
    var emptyHost = document.querySelector("[data-uploads-empty]");
    var quotaChip = document.querySelector("[data-quota-chip]");

    function load() {
      var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
      var user = current && current.user ? current.user : null;

      if (!user) {
        if (listHost) {
          clear(listHost);
          listHost.hidden = true;
        }
        if (emptyHost) {
          emptyHost.hidden = false;
        }
        if (quotaChip) {
          quotaChip.hidden = true;
        }
        return;
      }

      Promise.all([
        checkEligibility(user),
        db.collection("plugins").where("uploaderUid", "==", user.uid).get()
      ]).then(function (results) {
        var elig = results[0];
        var snap = results[1];
        if (quotaChip) {
          quotaChip.hidden = false;
          quotaChip.textContent = elig.remainingToday + " of " + DAILY_LIMIT + " uploads left today";
        }

        var items = snap.docs.map(function (docSnap) {
          return Object.assign({ id: docSnap.id }, docSnap.data());
        }).sort(function (a, b) {
          var aTime = toDate(a.submittedAt);
          var bTime = toDate(b.submittedAt);
          return (bTime ? bTime.getTime() : 0) - (aTime ? aTime.getTime() : 0);
        });

        if (!listHost || !emptyHost) {
          return;
        }
        clear(listHost);
        if (!items.length) {
          listHost.hidden = true;
          emptyHost.hidden = false;
          return;
        }
        emptyHost.hidden = true;
        listHost.hidden = false;
        items.forEach(function (item) {
          listHost.appendChild(renderSubmissionCard(item, user, load));
        });
      }).catch(function () {
        setStatus("[data-auth-message]", "Could not load your submissions right now.", "error");
      });
    }

    document.addEventListener("keyflaw:auth", load);
    load();
  }

  window.KeyflawPackage = {
    inspectPackage: inspectPackage,
    slugifyId: slugifyId,
    parseTags: parseTags
  };

  function init() {
    if (page === "upload") {
      initUploadPage();
    } else if (page === "uploads") {
      initMyUploadsPage();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
