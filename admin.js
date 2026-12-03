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
  var WORKER_URL = window.KEYFLAW_UPLOAD_URL || "https://keyflaw-upload.kagedrop.workers.dev";
  var TABS = [
    { id: "review", label: "Review queue", group: "Moderation" },
    { id: "reports", label: "Reports", group: "Moderation" },
    { id: "reviews", label: "Reviews", group: "Moderation" },
    { id: "featured", label: "Featured", group: "Store & Team" },
    { id: "users", label: "Users", group: "Store & Team" },
    { id: "admins", label: "Admins", group: "Store & Team", ownerOnly: true },
    { id: "publish", label: "Publish App", group: "Apps" },
    { id: "published", label: "Published Apps", group: "Apps" }
  ];

  var state = {
    user: null,
    isAdmin: false,
    isOwner: false,
    loaded: false,
    busy: false,
    activeTab: "review",
    pluginFilter: "all",
    ratingPluginQuery: "",
    userQuery: "",
    adminUserQuery: "",
    auditFilter: "all",
    selectedRatingPluginId: "",
    expandedUserUid: "",
    publishTargetId: "",
    editingAppId: "",
    plugins: [],
    pendingUploads: [],
    pendingVersions: [],
    apps: [],
    reports: [],
    users: [],
    admins: [],
    auditLogs: [],
    ratings: []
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
    var d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatDate(value) {
    var d = toDate(value);
    if (!d) {
      return "";
    }
    return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  function formatNumber(value) {
    try {
      return new Intl.NumberFormat().format(Number(value) || 0);
    } catch (error) {
      return String(Number(value) || 0);
    }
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

  function safeUrl(value) {
    if (!value) {
      return "";
    }
    try {
      var u = new URL(String(value).trim());
      if (u.protocol === "http:" || u.protocol === "https:") {
        return u.href;
      }
    } catch (error) {}
    return "";
  }

  function slugify(raw) {
    var clean = String(raw || "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "");
    if (!clean) {
      clean = "item";
    }
    if (!/^[a-z0-9]/.test(clean)) {
      clean = "k-" + clean;
    }
    return clean.slice(0, 64);
  }

  function setStatus(text, tone) {
    var box = document.querySelector("[data-admin-status]");
    if (!box) {
      return;
    }
    clear(box);
    box.classList.remove("is-danger", "is-warn", "is-success");
    if (!text) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (tone === "error") {
      box.classList.add("is-danger");
    } else if (tone === "success") {
      box.classList.add("is-success");
    }
    box.appendChild(el("p", null, text));
  }

  function addAuditEntry(batch, action, targetType, targetId, details) {
    if (!state.user) {
      return;
    }
    var ref = db.collection("auditLogs").doc();
    batch.set(ref, {
      actorUid: state.user.uid,
      actorName: state.user.displayName || state.user.email || "Admin",
      action: action,
      targetType: targetType,
      targetId: String(targetId || "").slice(0, 120),
      details: String(details || "").slice(0, 1000),
      at: firebase.firestore.FieldValue.serverTimestamp()
    });
  }

  function setLoadingModal(visible, title, note, pct) {
    var modal = document.querySelector("[data-admin-loading]");
    if (!modal) {
      return;
    }
    modal.hidden = !visible;
    if (!visible) {
      return;
    }
    var titleEl = modal.querySelector("[data-admin-loading-title]");
    var noteEl = modal.querySelector("[data-admin-loading-note]");
    var fillEl = modal.querySelector("[data-admin-loading-fill]");
    var pctEl = modal.querySelector("[data-admin-loading-pct]");
    var clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    if (titleEl && title) {
      titleEl.textContent = title;
    }
    if (noteEl && note !== undefined) {
      noteEl.textContent = note;
    }
    if (fillEl) {
      fillEl.style.width = clamped + "%";
    }
    if (pctEl) {
      pctEl.textContent = clamped + "%";
    }
  }

  function workerFetch(path, options) {
    if (!state.user) {
      return Promise.reject(new Error("Sign in required."));
    }
    return state.user.getIdToken().then(function (token) {
      var opts = Object.assign({}, options || {});
      opts.headers = Object.assign({}, opts.headers || {}, {
        Authorization: "Bearer " + token
      });
      return fetch(WORKER_URL + path, opts);
    }).then(function (res) {
      return res.json().catch(function () {
        return {};
      }).then(function (json) {
        if (!res.ok || json.ok === false) {
          throw new Error(json.error || "Worker request failed (HTTP " + res.status + ").");
        }
        return json;
      });
    });
  }

  var activeUploadXhr = null;

  function workerUploadWithProgress(path, payload, onProgress, contentType) {
    if (!state.user) {
      return Promise.reject(new Error("Sign in required."));
    }
    return state.user.getIdToken().then(function (token) {
      return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        activeUploadXhr = xhr;
        xhr.open("POST", WORKER_URL + path);
        xhr.setRequestHeader("Authorization", "Bearer " + token);
        if (contentType) {
          xhr.setRequestHeader("Content-Type", contentType);
        }

        xhr.upload.onprogress = function (event) {
          if (typeof onProgress === "function") {
            if (event.lengthComputable && event.total > 0) {
              onProgress(Math.round((event.loaded / event.total) * 100), event.loaded, event.total);
            } else {
              onProgress(25, event.loaded || 0, 0);
            }
          }
        };

        xhr.onload = function () {
          activeUploadXhr = null;
          var json = {};
          try {
            json = JSON.parse(xhr.responseText || "{}");
          } catch (error) {
            json = {};
          }
          if (xhr.status >= 200 && xhr.status < 300 && json.ok !== false) {
            resolve(json);
          } else {
            reject(new Error(json.error || "Upload failed (HTTP " + xhr.status + ")."));
          }
        };

        xhr.onerror = function () {
          activeUploadXhr = null;
          reject(new Error("Network error while uploading to Worker."));
        };

        xhr.onabort = function () {
          activeUploadXhr = null;
          reject(new Error("Upload was cancelled."));
        };

        xhr.send(payload);
      });
    });
  }

  function rebuildCatalog() {
    return Promise.all([
      db.collection("plugins").where("status", "==", "approved").get(),
      db.collection("apps").get()
    ]).then(function (results) {
      var pluginDocs = results[0].docs;
      var appDocs = results[1].docs;

      var plugins = pluginDocs.map(function (docSnap) {
        var d = docSnap.data() || {};
        return {
          id: docSnap.id,
          type: d.type === "kfplug" ? "kfplug" : "kfpack",
          name: d.name || "Untitled plugin",
          author: d.author || d.uploaderName || "Unknown",
          description: d.description || "",
          tags: Array.isArray(d.tags) ? d.tags : [],
          screenshotURL: d.screenshotURL || "",
          version: d.version || "1.0.0",
          versionCode: Number(d.versionCode) || 0,
          effects: Array.isArray(d.effects) ? d.effects : [],
          paramsPreview: d.paramsPreview || "",
          status: "approved",
          uploaderUid: d.uploaderUid || "",
          fileRepoPath: d.fileRepoPath || "",
          fileSize: Number(d.fileSize) || 0,
          downloadCount: Number(d.downloadCount) || 0,
          featured: Boolean(d.featured),
          featuredOrder: Number(d.featuredOrder) || 0,
          ratingAvg: Number(d.ratingAvg) || 0,
          ratingCount: Number(d.ratingCount) || 0,
          submittedAt: d.submittedAt || null,
          reviewedAt: d.reviewedAt || null
        };
      });

      return Promise.all(appDocs.map(function (docSnap) {
        var d = docSnap.data() || {};
        return db.collection("apps").doc(docSnap.id).collection("versions").get().then(function (vSnap) {
          var versions = vSnap.docs.map(function (vDoc) {
            var v = vDoc.data() || {};
            return {
              version: v.version || "1.0.0",
              versionCode: Number(v.versionCode) || 0,
              changelog: v.changelog || "",
              releaseAssetURL: v.releaseAssetURL || "",
              size: Number(v.size) || 0,
              releaseDate: v.releaseDate || null
            };
          }).sort(function (a, b) {
            return b.versionCode - a.versionCode;
          });
          return {
            id: docSnap.id,
            name: d.name || "Untitled app",
            iconURL: d.iconURL || "",
            description: d.description || "",
            featured: Boolean(d.featured),
            featuredOrder: Number(d.featuredOrder) || 0,
            downloadCount: Number(d.downloadCount) || 0,
            versions: versions
          };
        });
      })).then(function (apps) {
        return db.collection("catalog").doc("main").set({
          plugins: plugins,
          apps: apps,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        }).then(function () {
          try {
            localStorage.removeItem("keyflaw-catalog-v1");
          } catch (e) {}
        });
      });
    });
  }

  function loadPendingVersions(pendingList, plugins) {
    var pendingIds = {};
    plugins.forEach(function (p) {
      if (p.status === "pending") {
        pendingIds[p.id] = true;
      }
    });

    var updateTargets = pendingList.filter(function (item) {
      return item.pluginId && !pendingIds[item.pluginId];
    });

    return Promise.all(updateTargets.map(function (marker) {
      return db.collection("plugins").doc(marker.pluginId).collection("versions").where("status", "==", "pending").get().then(function (snap) {
        var parent = plugins.filter(function (p) {
          return p.id === marker.pluginId;
        })[0] || { id: marker.pluginId, name: marker.pluginId, type: marker.type, uploaderUid: marker.uid };
        return snap.docs.map(function (vDoc) {
          return Object.assign({
            versionDocId: vDoc.id,
            plugin: parent,
            markerUid: marker.uid
          }, vDoc.data());
        });
      }).catch(function () {
        return [];
      });
    })).then(function (groups) {
      return groups.reduce(function (acc, arr) {
        return acc.concat(arr);
      }, []);
    });
  }

  function loadAllData() {
    if (!state.user || !state.isAdmin) {
      return Promise.resolve();
    }

    return Promise.all([
      db.collection("plugins").get(),
      db.collection("pendingUploads").get(),
      db.collection("apps").get(),
      db.collection("reports").get(),
      db.collection("users").limit(200).get(),
      db.collection("auditLogs").orderBy("at", "desc").limit(100).get().catch(function () {
        return db.collection("auditLogs").limit(100).get();
      }),
      db.collection("admins").get()
    ]).then(function (results) {
      state.plugins = results[0].docs.map(function (d) {
        return Object.assign({ id: d.id }, d.data());
      }).sort(function (a, b) {
        var aT = toDate(a.submittedAt);
        var bT = toDate(b.submittedAt);
        return (bT ? bT.getTime() : 0) - (aT ? aT.getTime() : 0);
      });

      state.pendingUploads = results[1].docs.map(function (d) {
        return Object.assign({ uid: d.id }, d.data());
      });

      state.apps = results[2].docs.map(function (d) {
        return Object.assign({ id: d.id }, d.data());
      });

      state.reports = results[3].docs.map(function (d) {
        return Object.assign({ id: d.id }, d.data());
      }).sort(function (a, b) {
        if ((a.status || "open") !== (b.status || "open")) {
          return (a.status || "open") === "open" ? -1 : 1;
        }
        var aT = toDate(a.at);
        var bT = toDate(b.at);
        return (bT ? bT.getTime() : 0) - (aT ? aT.getTime() : 0);
      });

      var rawAdmins = results[6].docs.map(function (d) {
        return Object.assign({ uid: d.id }, d.data());
      });
      var ownerUids = {};
      rawAdmins.forEach(function (adm) {
        if (adm.role === "owner") {
          ownerUids[adm.uid] = true;
        }
      });

      state.users = results[4].docs.map(function (d) {
        return Object.assign({ uid: d.id }, d.data());
      }).filter(function (u) {
        return state.isOwner || !ownerUids[u.uid];
      });

      state.auditLogs = results[5].docs.map(function (d) {
        return Object.assign({ id: d.id }, d.data());
      }).filter(function (l) {
        return state.isOwner || (!ownerUids[l.actorUid] && !ownerUids[l.targetId]);
      }).sort(function (a, b) {
        var aT = toDate(a.at);
        var bT = toDate(b.at);
        return (bT ? bT.getTime() : 0) - (aT ? aT.getTime() : 0);
      });

      state.admins = state.isOwner ? rawAdmins : [];

      var userMap = {};
      state.users.forEach(function (u) {
        userMap[u.uid] = u;
      });
      var missingAdminProfiles = state.admins.filter(function (adm) {
        return (!adm.email || !adm.displayName) && !userMap[adm.uid];
      });

      return Promise.all([
        loadPendingVersions(state.pendingUploads, state.plugins),
        Promise.all(state.apps.map(function (appItem) {
          return db.collection("apps").doc(appItem.id).collection("versions").get().then(function (vSnap) {
            appItem.versions = vSnap.docs.map(function (vDoc) {
              return Object.assign({ id: vDoc.id }, vDoc.data());
            }).sort(function (a, b) {
              return (b.versionCode || 0) - (a.versionCode || 0);
            });
          }).catch(function () {
            appItem.versions = [];
          });
        })),
        Promise.all(missingAdminProfiles.map(function (adm) {
          return db.collection("users").doc(adm.uid).get().then(function (snap) {
            if (snap.exists) {
              userMap[adm.uid] = Object.assign({ uid: snap.id }, snap.data());
            }
          }).catch(function () {});
        }))
      ]).then(function (extra) {
        state.admins.forEach(function (adm) {
          var profile = userMap[adm.uid];
          if (profile) {
            if (!adm.email && profile.email) adm.email = profile.email;
            if (!adm.displayName && profile.displayName) adm.displayName = profile.displayName;
          }
          if (state.user && adm.uid === state.user.uid) {
            if (!adm.email && state.user.email) adm.email = state.user.email;
            if (!adm.displayName && state.user.displayName) adm.displayName = state.user.displayName;
          }
        });
        state.admins.sort(function (a, b) {
          if ((a.role === "owner") !== (b.role === "owner")) {
            return a.role === "owner" ? -1 : 1;
          }
          return (a.displayName || a.email || a.uid).localeCompare(b.displayName || b.email || b.uid);
        });
        state.pendingVersions = extra[0];
        state.loaded = true;
        if (!state.selectedRatingPluginId && state.plugins.length) {
          var firstApproved = state.plugins.filter(function (p) {
            return p.status === "approved";
          })[0] || state.plugins[0];
          state.selectedRatingPluginId = firstApproved.id;
        }
        renderWorkspace();
      });
    }).catch(function (error) {
      setStatus(error.message || "Could not load admin workspace data.", "error");
    });
  }

  function runAction(label, fn) {
    if (state.busy) {
      return;
    }
    state.busy = true;
    setStatus(label + "...", "");
    Promise.resolve().then(fn).then(function () {
      return loadAllData();
    }).catch(function (error) {
      setStatus(error && error.message ? error.message : "Action failed.", "error");
    }).finally(function () {
      setLoadingModal(false);
      state.busy = false;
    });
  }

  function renderTabs() {
    var host = document.querySelector("[data-admin-tabs]");
    if (!host) {
      return;
    }
    clear(host);
    var pendingCount = state.plugins.filter(function (p) {
      return p.status === "pending";
    }).length + state.pendingVersions.length;
    var openReports = state.reports.filter(function (r) {
      return (r.status || "open") === "open";
    }).length;

    var groupsOrder = ["Moderation", "Store & Team", "Apps"];
    groupsOrder.forEach(function (groupName) {
      var groupTabs = TABS.filter(function (tab) {
        return tab.group === groupName && (!tab.ownerOnly || state.isOwner);
      });
      if (!groupTabs.length) {
        return;
      }
      var groupBox = el("div", "card admin-nav-group");
      groupBox.appendChild(el("span", "admin-nav-label", groupName));
      var pills = el("div", "admin-nav-pills");
      groupTabs.forEach(function (tab) {
        var label = tab.label;
        if (tab.id === "review" && pendingCount > 0) {
          label += " (" + pendingCount + ")";
        } else if (tab.id === "reports" && openReports > 0) {
          label += " (" + openReports + ")";
        }
        var btn = el("button", "filter-tab" + (state.activeTab === tab.id ? " is-active" : ""), label);
        btn.type = "button";
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", state.activeTab === tab.id ? "true" : "false");
        btn.addEventListener("click", function () {
          state.activeTab = tab.id;
          renderWorkspace();
        });
        pills.appendChild(btn);
      });
      groupBox.appendChild(pills);
      host.appendChild(groupBox);
    });
  }

  function buildPluginAdminCard(plugin, isPending) {
    var isRejected = plugin.status === "rejected";
    var card = el("details", "card admin-item admin-collapse" + (isRejected ? " is-rejected-entry" : ""));
    if (isPending) {
      card.open = true;
    }

    var summary = el("summary", "admin-collapse-summary");
    var summaryLeft = el("div", "admin-collapse-meta");
    summaryLeft.appendChild(el("strong", null, plugin.name || plugin.id));
    summaryLeft.appendChild(el("span", "hint", "by " + (plugin.author || "Unknown") + " | id: " + plugin.id));
    summary.appendChild(summaryLeft);

    var chips = el("div", "plugin-chips");
    chips.appendChild(el("span", "chip chip-small", plugin.type || "kfpack"));
    chips.appendChild(el("span", "chip chip-small", "v" + (plugin.version || "1.0.0")));
    chips.appendChild(el("span", "chip chip-small chip-status-" + (plugin.status || "pending"), plugin.status || "pending"));
    summary.appendChild(chips);
    card.appendChild(summary);

    var body = el("div", "admin-collapse-body");
    body.appendChild(el("p", "hint", "Uploader: " + (plugin.uploaderName || plugin.uploaderUid || "unknown") + (plugin.fileRepoPath ? " | File: " + plugin.fileRepoPath : "")));

    if (isRejected) {
      if (plugin.rejectReason) {
        var reasonBox = el("div", "notice-box is-danger");
        reasonBox.appendChild(el("strong", null, "Rejection reason"));
        reasonBox.appendChild(el("p", null, plugin.rejectReason));
        body.appendChild(reasonBox);
      }

      var rejectedActions = el("div", "plugin-actions");
      var recoverBtn = el("button", "btn btn-primary btn-small", "Recover");
      recoverBtn.type = "button";
      recoverBtn.addEventListener("click", function () {
        runAction("Recovering " + plugin.id, function () {
          var batch = db.batch();
          batch.update(db.collection("plugins").doc(plugin.id), {
            status: "pending",
            rejectReason: "",
            reviewedAt: null
          });
          addAuditEntry(batch, "recover", "plugin", plugin.id, "Recovered rejected plugin back to pending");
          return batch.commit().then(rebuildCatalog).then(function () {
            setStatus("Recovered " + (plugin.name || plugin.id) + " back to Pending.", "success");
          });
        });
      });
      rejectedActions.appendChild(recoverBtn);

      var delRejectedBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Delete");
      delRejectedBtn.type = "button";
      delRejectedBtn.addEventListener("click", function () {
        if (!window.confirm("Delete " + (plugin.name || plugin.id) + " completely and remove its repository file?")) {
          return;
        }
        runAction("Deleting " + plugin.id, function () {
          var removeFile = plugin.fileRepoPath && /^files\/(kfpack|kfplug)\//.test(plugin.fileRepoPath)
            ? workerFetch("/admin/delete-file", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ path: plugin.fileRepoPath })
            })
            : Promise.resolve();
          return removeFile.then(function () {
            var batch = db.batch();
            batch.delete(db.collection("plugins").doc(plugin.id));
            if (plugin.uploaderUid) {
              batch.delete(db.collection("pendingUploads").doc(plugin.uploaderUid));
            }
            addAuditEntry(batch, "delete", "plugin", plugin.id, "Deleted rejected plugin completely");
            return batch.commit();
          }).then(rebuildCatalog).then(function () {
            setStatus("Deleted " + plugin.id + " completely.", "success");
          });
        });
      });
      rejectedActions.appendChild(delRejectedBtn);

      body.appendChild(rejectedActions);
      card.appendChild(body);
      return card;
    }

    if (Array.isArray(plugin.effects) && plugin.effects.length) {
      var effects = el("div", "effect-chips");
      plugin.effects.slice(0, 10).forEach(function (eff) {
        effects.appendChild(el("span", "chip chip-small", String(eff)));
      });
      body.appendChild(effects);
    }

    if (plugin.paramsPreview) {
      body.appendChild(el("pre", "params-preview card", plugin.paramsPreview));
    }

    var editGrid = el("div", "upload-fields");
    var nameField = el("label", "field");
    nameField.appendChild(el("span", null, "Name"));
    var nameInput = el("input", "input");
    nameInput.value = plugin.name || "";
    nameField.appendChild(nameInput);
    editGrid.appendChild(nameField);

    var authorField = el("label", "field");
    authorField.appendChild(el("span", null, "Author"));
    var authorInput = el("input", "input");
    authorInput.value = plugin.author || "";
    authorField.appendChild(authorInput);
    editGrid.appendChild(authorField);

    var tagsField = el("label", "field");
    tagsField.appendChild(el("span", null, "Tags"));
    var tagsInput = el("input", "input");
    tagsInput.value = Array.isArray(plugin.tags) ? plugin.tags.join(", ") : "";
    tagsField.appendChild(tagsInput);
    editGrid.appendChild(tagsField);

    var logoField = el("div", "field upload-field-wide");
    logoField.appendChild(el("span", null, "Plugin logo / image (.png or .jpg)"));
    var logoPicker = el("div", "plugin-logo-picker");
    var logoThumb = el("img", "published-app-thumb");
    logoThumb.alt = "";
    var keepLogoUrl = plugin.screenshotURL || "";
    var logoObjectUrl = "";
    if (keepLogoUrl) {
      logoThumb.src = keepLogoUrl;
    } else {
      logoThumb.hidden = true;
    }
    var logoFileInput = el("input", "input");
    logoFileInput.type = "file";
    logoFileInput.accept = ".png,.jpg,.jpeg";
    var removeLogoBtn = el("button", "btn btn-ghost btn-small", "Remove logo");
    removeLogoBtn.type = "button";
    removeLogoBtn.hidden = !keepLogoUrl;

    logoFileInput.addEventListener("change", function () {
      var imgFile = logoFileInput.files && logoFileInput.files[0];
      if (!imgFile) {
        return;
      }
      if (!/\.(png|jpe?g)$/i.test(imgFile.name || "")) {
        logoFileInput.value = "";
        setStatus("Plugin image must be a .png or .jpg file.", "error");
        return;
      }
      if (imgFile.size > 2 * 1024 * 1024) {
        logoFileInput.value = "";
        setStatus("Plugin image must be 2 MB or smaller.", "error");
        return;
      }
      if (logoObjectUrl) {
        try { URL.revokeObjectURL(logoObjectUrl); } catch (e) {}
      }
      logoObjectUrl = URL.createObjectURL(imgFile);
      logoThumb.src = logoObjectUrl;
      logoThumb.hidden = false;
      removeLogoBtn.hidden = false;
    });

    removeLogoBtn.addEventListener("click", function () {
      logoFileInput.value = "";
      if (logoObjectUrl) {
        try { URL.revokeObjectURL(logoObjectUrl); } catch (e) {}
        logoObjectUrl = "";
      }
      keepLogoUrl = "";
      logoThumb.hidden = true;
      logoThumb.removeAttribute("src");
      removeLogoBtn.hidden = true;
    });

    logoPicker.appendChild(logoThumb);
    logoPicker.appendChild(logoFileInput);
    logoPicker.appendChild(removeLogoBtn);
    logoField.appendChild(logoPicker);
    editGrid.appendChild(logoField);

    var descField = el("label", "field upload-field-wide");
    descField.appendChild(el("span", null, "Description"));
    var descInput = el("textarea", "textarea");
    descInput.rows = 2;
    descInput.value = plugin.description || "";
    descField.appendChild(descInput);
    editGrid.appendChild(descField);
    body.appendChild(editGrid);

    var rejectField = el("label", "field");
    rejectField.appendChild(el("span", null, state.isOwner ? "Rejection reason (optional for owner)" : "Rejection reason (required)"));
    var rejectInput = el("input", "input");
    rejectInput.placeholder = state.isOwner ? "Optional reason for creator" : "Explain what needs to be fixed";
    rejectInput.value = plugin.rejectReason || "";
    rejectField.appendChild(rejectInput);
    body.appendChild(rejectField);

    function resolveEditedFields() {
      var imgFile = logoFileInput.files && logoFileInput.files[0];
      var logoPromise;
      if (imgFile) {
        setLoadingModal(true, "Uploading plugin image...", "Uploading " + imgFile.name + "...", 25);
        var fd = new FormData();
        fd.append("file", imgFile);
        fd.append("name", slugify(plugin.id || nameInput.value || "plugin-logo"));
        logoPromise = workerUploadWithProgress("/admin/upload-asset", fd, function (pct) {
          setLoadingModal(true, "Uploading plugin image...", "Uploading (" + pct + "%)", Math.max(15, pct));
        }).then(function (res) {
          return res && res.url ? safeUrl(res.url) : "";
        });
      } else {
        logoPromise = Promise.resolve(keepLogoUrl ? safeUrl(keepLogoUrl) : "");
      }
      return logoPromise.then(function (resolvedUrl) {
        return {
          name: nameInput.value.trim() || plugin.name,
          author: authorInput.value.trim() || plugin.author,
          tags: parseTags(tagsInput.value),
          screenshotURL: resolvedUrl,
          description: descInput.value.trim().slice(0, 2000)
        };
      });
    }

    var actions = el("div", "plugin-actions");
    if (isPending || plugin.status !== "approved") {
      var acceptBtn = el("button", "btn btn-primary btn-small", "Accept");
      acceptBtn.type = "button";
      acceptBtn.addEventListener("click", function () {
        runAction("Approving " + plugin.id, function () {
          return resolveEditedFields().then(function (updates) {
            var fullUpdates = Object.assign({}, updates, {
              status: "approved",
              rejectReason: "",
              reviewedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            var batch = db.batch();
            batch.update(db.collection("plugins").doc(plugin.id), fullUpdates);
            if (plugin.uploaderUid) {
              batch.delete(db.collection("pendingUploads").doc(plugin.uploaderUid));
            }
            addAuditEntry(batch, "approve", "plugin", plugin.id, "Approved v" + (plugin.version || "1.0.0"));
            return batch.commit().then(rebuildCatalog).then(function () {
              setStatus("Approved " + fullUpdates.name + " and updated catalog.", "success");
            });
          });
        });
      });
      actions.appendChild(acceptBtn);
    }

    var saveBtn = el("button", "btn btn-ghost btn-small", "Save metadata");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", function () {
      runAction("Saving " + plugin.id, function () {
        return resolveEditedFields().then(function (updates) {
          var batch = db.batch();
          batch.update(db.collection("plugins").doc(plugin.id), updates);
          addAuditEntry(batch, "edit", "plugin", plugin.id, "Updated listing metadata");
          return batch.commit().then(rebuildCatalog).then(function () {
            setStatus("Saved metadata for " + updates.name + ".", "success");
          });
        });
      });
    });
    actions.appendChild(saveBtn);

    var rejectBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Reject");
    rejectBtn.type = "button";
    rejectBtn.addEventListener("click", function () {
      var reason = rejectInput.value.trim();
      if (!reason && !state.isOwner) {
        setStatus("Enter a rejection reason before rejecting.", "error");
        return;
      }
      if (!reason) {
        reason = "Rejected by owner.";
      }
      runAction("Rejecting " + plugin.id, function () {
        var batch = db.batch();
        batch.update(db.collection("plugins").doc(plugin.id), {
          status: "rejected",
          rejectReason: reason,
          reviewedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        if (plugin.uploaderUid) {
          batch.delete(db.collection("pendingUploads").doc(plugin.uploaderUid));
        }
        addAuditEntry(batch, "reject", "plugin", plugin.id, reason);
        return batch.commit().then(rebuildCatalog).then(function () {
          setStatus("Rejected " + plugin.id + ".", "success");
        });
      });
    });
    actions.appendChild(rejectBtn);

    var deleteBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Delete");
    deleteBtn.type = "button";
    deleteBtn.addEventListener("click", function () {
      if (!window.confirm("Delete " + (plugin.name || plugin.id) + " and remove its repository file?")) {
        return;
      }
      runAction("Deleting " + plugin.id, function () {
        var removeFile = plugin.fileRepoPath && /^files\/(kfpack|kfplug)\//.test(plugin.fileRepoPath)
          ? workerFetch("/admin/delete-file", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: plugin.fileRepoPath })
          })
          : Promise.resolve();

        return removeFile.then(function () {
          var batch = db.batch();
          batch.delete(db.collection("plugins").doc(plugin.id));
          if (plugin.uploaderUid) {
            batch.delete(db.collection("pendingUploads").doc(plugin.uploaderUid));
          }
          addAuditEntry(batch, "delete", "plugin", plugin.id, "Deleted plugin and repo binary");
          return batch.commit();
        }).then(rebuildCatalog).then(function () {
          setStatus("Deleted " + plugin.id + ".", "success");
        });
      });
    });
    actions.appendChild(deleteBtn);

    body.appendChild(actions);
    card.appendChild(body);
    return card;
  }

  function buildPendingVersionCard(ver) {
    var card = el("article", "card panel admin-item");
    var chips = el("div", "plugin-chips");
    chips.appendChild(el("span", "chip chip-small chip-accent", "Version update"));
    chips.appendChild(el("span", "chip chip-small", "v" + (ver.version || "1.0.0")));
    chips.appendChild(el("span", "chip chip-small chip-status-pending", "pending"));
    card.appendChild(chips);
    card.appendChild(el("h3", null, (ver.plugin && ver.plugin.name) || ver.plugin.id));
    card.appendChild(el("p", "hint", "File: " + (ver.fileRepoPath || "")));
    if (ver.changelog) {
      card.appendChild(el("p", "version-notes", ver.changelog));
    }

    var actions = el("div", "plugin-actions");
    var approveBtn = el("button", "btn btn-primary btn-small", "Approve version");
    approveBtn.type = "button";
    approveBtn.addEventListener("click", function () {
      runAction("Approving version v" + ver.version, function () {
        var batch = db.batch();
        var pluginRef = db.collection("plugins").doc(ver.plugin.id);
        var verRef = pluginRef.collection("versions").doc(ver.versionDocId);
        batch.update(verRef, { status: "approved" });
        batch.update(pluginRef, {
          version: ver.version,
          versionCode: Number(ver.versionCode) || 1,
          fileRepoPath: ver.fileRepoPath || "",
          reviewedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        if (ver.markerUid) {
          batch.delete(db.collection("pendingUploads").doc(ver.markerUid));
        }
        addAuditEntry(batch, "approve", "version", ver.plugin.id, "Approved version v" + ver.version);
        return batch.commit().then(rebuildCatalog).then(function () {
          setStatus("Approved v" + ver.version + " for " + ver.plugin.name + ".", "success");
        });
      });
    });
    actions.appendChild(approveBtn);

    var rejectBtn = el("button", "btn btn-ghost btn-small", "Reject version");
    rejectBtn.type = "button";
    rejectBtn.addEventListener("click", function () {
      runAction("Rejecting version v" + ver.version, function () {
        var batch = db.batch();
        var verRef = db.collection("plugins").doc(ver.plugin.id).collection("versions").doc(ver.versionDocId);
        batch.update(verRef, { status: "rejected" });
        if (ver.markerUid) {
          batch.delete(db.collection("pendingUploads").doc(ver.markerUid));
        }
        addAuditEntry(batch, "reject", "version", ver.plugin.id, "Rejected version v" + ver.version);
        return batch.commit().then(function () {
          setStatus("Rejected version update v" + ver.version + ".", "success");
        });
      });
    });
    actions.appendChild(rejectBtn);

    var deleteBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Delete version");
    deleteBtn.type = "button";
    deleteBtn.addEventListener("click", function () {
      runAction("Deleting version v" + ver.version, function () {
        var removeFile = ver.fileRepoPath && /^files\/(kfpack|kfplug)\//.test(ver.fileRepoPath)
          ? workerFetch("/admin/delete-file", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: ver.fileRepoPath })
          })
          : Promise.resolve();
        return removeFile.then(function () {
          var batch = db.batch();
          batch.delete(db.collection("plugins").doc(ver.plugin.id).collection("versions").doc(ver.versionDocId));
          if (ver.markerUid) {
            batch.delete(db.collection("pendingUploads").doc(ver.markerUid));
          }
          addAuditEntry(batch, "delete", "version", ver.plugin.id, "Deleted pending version v" + ver.version);
          return batch.commit();
        }).then(function () {
          setStatus("Deleted version v" + ver.version + ".", "success");
        });
      });
    });
    actions.appendChild(deleteBtn);

    card.appendChild(actions);
    return card;
  }

  function renderReviewSection(host, title, typeKey, plugins, pendingVersions) {
    var section = el("div", "admin-review-group");
    var head = el("div", "admin-divider-head");
    head.appendChild(el("h2", null, title + " (" + (plugins.length + pendingVersions.length) + ")"));
    section.appendChild(head);

    if (!plugins.length && !pendingVersions.length) {
      section.appendChild(el("div", "card panel", "No pending or rejected ." + typeKey + " submissions."));
    } else {
      plugins.forEach(function (plugin) {
        section.appendChild(buildPluginAdminCard(plugin, plugin.status === "pending"));
      });
      pendingVersions.forEach(function (ver) {
        section.appendChild(buildPendingVersionCard(ver));
      });
    }
    host.appendChild(section);
  }

  function renderReviewTab(host) {
    var queueItems = state.plugins.filter(function (p) {
      return p.status === "pending" || p.status === "rejected";
    }).sort(function (a, b) {
      if (a.status !== b.status) {
        return a.status === "pending" ? -1 : 1;
      }
      return 0;
    });

    var kfpackItems = queueItems.filter(function (p) { return p.type !== "kfplug"; });
    var kfplugItems = queueItems.filter(function (p) { return p.type === "kfplug"; });
    var kfpackUpdates = state.pendingVersions.filter(function (v) { return (v.plugin && v.plugin.type) !== "kfplug"; });
    var kfplugUpdates = state.pendingVersions.filter(function (v) { return v.plugin && v.plugin.type === "kfplug"; });

    renderReviewSection(host, ".kfpack Review Queue", "kfpack", kfpackItems, kfpackUpdates);
    renderReviewSection(host, ".kfplug Review Queue", "kfplug", kfplugItems, kfplugUpdates);

    var approved = state.plugins.filter(function (p) { return p.status === "approved"; });
    var approvedBox = el("details", "admin-approved-box");
    var approvedSummary = el("summary", "admin-approved-summary", "Approved listings (" + approved.length + ")");
    approvedBox.appendChild(approvedSummary);
    var approvedBody = el("div", "admin-collapse-body");
    if (!approved.length) {
      approvedBody.appendChild(el("div", "card panel", "No approved plugins yet."));
    } else {
      approved.forEach(function (plugin) {
        approvedBody.appendChild(buildPluginAdminCard(plugin, false));
      });
    }
    approvedBox.appendChild(approvedBody);
    host.appendChild(approvedBox);
  }

  function renderReportsTab(host) {
    host.appendChild(el("h2", null, "Reports (" + state.reports.length + ")"));
    if (!state.reports.length) {
      host.appendChild(el("div", "card panel", "No user reports yet."));
      return;
    }

    state.reports.forEach(function (rep) {
      var card = el("article", "card panel admin-item");
      var chips = el("div", "plugin-chips");
      chips.appendChild(el("span", "chip chip-small", rep.reason || "other"));
      chips.appendChild(el("span", "chip chip-small " + ((rep.status || "open") === "open" ? "chip-status-rejected" : "chip-status-approved"), rep.status || "open"));
      card.appendChild(chips);
      card.appendChild(el("h3", null, "Plugin: " + rep.pluginId));
      if (rep.details) {
        card.appendChild(el("p", null, rep.details));
      }
      card.appendChild(el("p", "hint", "Reporter: " + (rep.reporterUid || "unknown") + (rep.at ? " | " + formatDate(rep.at) : "")));

      if ((rep.status || "open") === "open") {
        var actions = el("div", "plugin-actions");
        var dismissBtn = el("button", "btn btn-ghost btn-small", "Dismiss report");
        dismissBtn.type = "button";
        dismissBtn.addEventListener("click", function () {
          runAction("Dismissing report", function () {
            var batch = db.batch();
            batch.update(db.collection("reports").doc(rep.id), {
              status: "closed",
              closedAt: firebase.firestore.FieldValue.serverTimestamp(),
              closedBy: state.user.uid
            });
            addAuditEntry(batch, "edit", "report", rep.id, "Dismissed report on " + rep.pluginId);
            return batch.commit().then(function () {
              setStatus("Report dismissed.", "success");
            });
          });
        });
        actions.appendChild(dismissBtn);

        var rejectPluginBtn = el("button", "btn btn-primary btn-small", "Reject plugin & close");
        rejectPluginBtn.type = "button";
        rejectPluginBtn.addEventListener("click", function () {
          runAction("Rejecting reported plugin", function () {
            var batch = db.batch();
            batch.update(db.collection("plugins").doc(rep.pluginId), {
              status: "rejected",
              rejectReason: "Removed following user report (" + (rep.reason || "policy") + ").",
              reviewedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            batch.update(db.collection("reports").doc(rep.id), {
              status: "closed",
              closedAt: firebase.firestore.FieldValue.serverTimestamp(),
              closedBy: state.user.uid
            });
            addAuditEntry(batch, "reject", "plugin", rep.pluginId, "Rejected via report " + rep.id);
            return batch.commit().then(rebuildCatalog).then(function () {
              setStatus("Plugin rejected and report closed.", "success");
            });
          });
        });
        actions.appendChild(rejectPluginBtn);
        card.appendChild(actions);
      }
      host.appendChild(card);
    });
  }

  function recomputePluginRating(pluginId) {
    return db.collection("plugins").doc(pluginId).collection("ratings").get().then(function (snap) {
      var count = snap.size;
      var total = 0;
      snap.docs.forEach(function (d) {
        total += Number(d.data().stars) || 0;
      });
      var avg = count > 0 ? Number((total / count).toFixed(2)) : 0;
      return db.collection("plugins").doc(pluginId).update({
        ratingAvg: avg,
        ratingCount: count
      });
    });
  }

  function loadSelectedRatings() {
    if (!state.selectedRatingPluginId) {
      state.ratings = [];
      return Promise.resolve();
    }
    return db.collection("plugins").doc(state.selectedRatingPluginId).collection("ratings").get().then(function (snap) {
      state.ratings = snap.docs.map(function (d) {
        return Object.assign({ uid: d.id }, d.data());
      });
    });
  }

  function renderReviewsTab(host) {
    host.appendChild(el("h2", null, "Reviews moderation"));
    if (!state.plugins.length) {
      host.appendChild(el("div", "card panel", "No plugins available."));
      return;
    }

    var picker = el("div", "card panel admin-picker");
    var searchField = el("label", "field");
    searchField.appendChild(el("span", null, "Search plugins"));
    var searchInput = el("input", "input");
    searchInput.type = "search";
    searchInput.placeholder = "Filter by plugin name, ID, or author";
    searchInput.value = state.ratingPluginQuery;
    searchField.appendChild(searchInput);
    picker.appendChild(searchField);

    var field = el("label", "field");
    field.appendChild(el("span", null, "Select plugin"));
    var select = el("select", "select");

    function populateOptions() {
      clear(select);
      var q = state.ratingPluginQuery.trim().toLowerCase();
      var matches = state.plugins.filter(function (p) {
        if (!q) {
          return true;
        }
        return [p.name, p.id, p.author].join(" ").toLowerCase().indexOf(q) !== -1;
      });
      if (!matches.length) {
        var noneOpt = el("option", null, "No plugins match search");
        noneOpt.value = "";
        select.appendChild(noneOpt);
        return;
      }
      matches.forEach(function (p) {
        var opt = el("option", null, (p.name || p.id) + " (" + (p.ratingCount || 0) + " ratings)");
        opt.value = p.id;
        opt.selected = p.id === state.selectedRatingPluginId;
        select.appendChild(opt);
      });
      if (!matches.some(function (p) { return p.id === state.selectedRatingPluginId; })) {
        state.selectedRatingPluginId = matches[0].id;
        select.value = matches[0].id;
      }
    }

    populateOptions();
    searchInput.addEventListener("input", function () {
      state.ratingPluginQuery = searchInput.value;
      populateOptions();
    });
    select.addEventListener("change", function () {
      state.selectedRatingPluginId = select.value;
      if (state.selectedRatingPluginId) {
        runAction("Loading reviews", loadSelectedRatings);
      }
    });
    field.appendChild(select);
    picker.appendChild(field);

    var loadBtn = el("button", "btn btn-ghost btn-small", "Load reviews");
    loadBtn.type = "button";
    loadBtn.addEventListener("click", function () {
      runAction("Loading reviews", loadSelectedRatings);
    });
    picker.appendChild(loadBtn);
    host.appendChild(picker);

    if (!state.ratings.length) {
      host.appendChild(el("div", "card panel", "No loaded reviews for this plugin (click Load reviews or pick another plugin)."));
      return;
    }

    state.ratings.forEach(function (rev) {
      var card = el("article", "card panel admin-item");
      card.appendChild(el("strong", null, (rev.displayName || rev.uid) + " (" + rev.uid + ")"));
      var starsSelect = el("select", "select");
      [5, 4, 3, 2, 1].forEach(function (n) {
        var o = el("option", null, n + " / 5");
        o.value = String(n);
        o.selected = Number(rev.stars) === n;
        starsSelect.appendChild(o);
      });
      var commentInput = el("textarea", "textarea");
      commentInput.rows = 2;
      commentInput.value = rev.comment || "";
      card.appendChild(starsSelect);
      card.appendChild(commentInput);

      var actions = el("div", "plugin-actions");
      var saveBtn = el("button", "btn btn-primary btn-small", "Save review");
      saveBtn.type = "button";
      saveBtn.addEventListener("click", function () {
        runAction("Updating review", function () {
          var batch = db.batch();
          batch.update(db.collection("plugins").doc(state.selectedRatingPluginId).collection("ratings").doc(rev.uid), {
            stars: parseInt(starsSelect.value, 10) || 5,
            comment: commentInput.value.trim().slice(0, 1000),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          addAuditEntry(batch, "edit", "rating", state.selectedRatingPluginId + "/" + rev.uid, "Moderated rating");
          return batch.commit()
            .then(function () { return recomputePluginRating(state.selectedRatingPluginId); })
            .then(rebuildCatalog)
            .then(loadSelectedRatings)
            .then(function () { setStatus("Review updated.", "success"); });
        });
      });
      actions.appendChild(saveBtn);

      var delBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Delete review");
      delBtn.type = "button";
      delBtn.addEventListener("click", function () {
        runAction("Deleting review", function () {
          var batch = db.batch();
          batch.delete(db.collection("plugins").doc(state.selectedRatingPluginId).collection("ratings").doc(rev.uid));
          addAuditEntry(batch, "delete", "rating", state.selectedRatingPluginId + "/" + rev.uid, "Deleted rating");
          return batch.commit()
            .then(function () { return recomputePluginRating(state.selectedRatingPluginId); })
            .then(rebuildCatalog)
            .then(loadSelectedRatings)
            .then(function () { setStatus("Review deleted.", "success"); });
        });
      });
      actions.appendChild(delBtn);
      card.appendChild(actions);
      host.appendChild(card);
    });
  }

  function renderFeaturedTab(host) {
    host.appendChild(el("h2", null, "Featured hero manager"));
    var items = [];
    state.plugins.filter(function (p) {
      return p.status === "approved";
    }).forEach(function (p) {
      items.push({ kind: "plugin", collection: "plugins", id: p.id, name: p.name, featured: Boolean(p.featured), featuredOrder: Number(p.featuredOrder) || 0 });
    });
    state.apps.forEach(function (a) {
      items.push({ kind: "app", collection: "apps", id: a.id, name: a.name, featured: Boolean(a.featured), featuredOrder: Number(a.featuredOrder) || 0 });
    });
    items.sort(function (a, b) {
      if (a.featured !== b.featured) {
        return a.featured ? -1 : 1;
      }
      return (a.featuredOrder || 9999) - (b.featuredOrder || 9999) || a.name.localeCompare(b.name);
    });

    if (!items.length) {
      host.appendChild(el("div", "card panel", "No approved plugins or apps to feature yet."));
      return;
    }

    items.forEach(function (item) {
      var card = el("div", "card panel featured-row");
      var info = el("div", "featured-row-info");
      info.appendChild(el("span", "chip chip-small", item.kind));
      info.appendChild(el("strong", null, item.name));
      card.appendChild(info);

      var controls = el("div", "featured-row-controls");
      var checkLabel = el("label", "check-field");
      var check = el("input");
      check.type = "checkbox";
      check.checked = item.featured;
      checkLabel.appendChild(check);
      checkLabel.appendChild(el("span", null, "Pinned"));
      controls.appendChild(checkLabel);

      var orderInput = el("input", "input order-input");
      orderInput.type = "number";
      orderInput.min = "0";
      orderInput.value = String(item.featuredOrder);
      orderInput.setAttribute("aria-label", "Featured order for " + item.name);
      controls.appendChild(orderInput);

      var saveBtn = el("button", "btn btn-primary btn-small", "Save");
      saveBtn.type = "button";
      saveBtn.addEventListener("click", function () {
        runAction("Updating featured state", function () {
          var pinned = check.checked;
          var order = parseInt(orderInput.value, 10) || 0;
          var batch = db.batch();
          batch.update(db.collection(item.collection).doc(item.id), {
            featured: pinned,
            featuredOrder: order
          });
          addAuditEntry(batch, "feature", item.kind, item.id, (pinned ? "Pinned" : "Unpinned") + " (order " + order + ")");
          return batch.commit().then(rebuildCatalog).then(function () {
            setStatus("Updated featured state for " + item.name + ".", "success");
          });
        });
      });
      controls.appendChild(saveBtn);
      card.appendChild(controls);
      host.appendChild(card);
    });
  }

  function renderUsersTab(host) {
    host.appendChild(el("h2", null, "Users (" + state.users.length + ")"));
    var searchField = el("label", "field");
    searchField.appendChild(el("span", null, "Filter users"));
    var search = el("input", "input");
    search.type = "search";
    search.placeholder = "Name, email, or UID";
    search.value = state.userQuery;
    search.addEventListener("input", function () {
      state.userQuery = search.value;
      renderWorkspace();
    });
    searchField.appendChild(search);
    host.appendChild(searchField);

    var q = state.userQuery.trim().toLowerCase();
    var list = state.users.filter(function (u) {
      if (!q) {
        return true;
      }
      return [u.displayName, u.email, u.uid].join(" ").toLowerCase().indexOf(q) !== -1;
    });

    list.forEach(function (u) {
      var card = el("article", "card panel admin-item");
      var head = el("div", "upload-item-head");
      head.appendChild(el("strong", null, u.displayName || "Keyflaw user"));
      head.appendChild(el("span", "chip chip-small " + (u.banned ? "chip-status-rejected" : "chip-status-approved"), u.banned ? "banned" : "active"));
      card.appendChild(head);
      card.appendChild(el("p", "hint", (u.email || "No email") + " | UID: " + u.uid));
      card.appendChild(el("p", "hint", "Uploads today: " + (u.uploadCountToday || 0) + " (" + (u.lastUploadDay || "never") + ") | Last seen: " + (formatDate(u.lastSeen) || "unknown")));

      var actions = el("div", "plugin-actions");
      var banBtn = el("button", "btn " + (u.banned ? "btn-primary" : "btn-ghost") + " btn-small", u.banned ? "Unban user" : "Ban user");
      banBtn.type = "button";
      banBtn.addEventListener("click", function () {
        var nextBan = !u.banned;
        runAction((nextBan ? "Banning " : "Unbanning ") + u.uid, function () {
          var batch = db.batch();
          batch.update(db.collection("users").doc(u.uid), { banned: nextBan });
          addAuditEntry(batch, nextBan ? "ban" : "unban", "user", u.uid, (nextBan ? "Banned " : "Unbanned ") + (u.email || u.uid));
          return batch.commit().then(function () {
            setStatus((nextBan ? "Banned " : "Unbanned ") + (u.displayName || u.uid) + ".", "success");
          });
        });
      });
      actions.appendChild(banBtn);

      var histBtn = el("button", "btn btn-ghost btn-small", state.expandedUserUid === u.uid ? "Hide history" : "Upload history");
      histBtn.type = "button";
      histBtn.addEventListener("click", function () {
        state.expandedUserUid = state.expandedUserUid === u.uid ? "" : u.uid;
        renderWorkspace();
      });
      actions.appendChild(histBtn);
      card.appendChild(actions);

      if (state.expandedUserUid === u.uid) {
        var box = el("div", "user-history");
        var uploads = state.plugins.filter(function (p) {
          return p.uploaderUid === u.uid;
        });
        box.appendChild(el("p", "hint", "Submissions (" + uploads.length + ")"));
        uploads.forEach(function (up) {
          box.appendChild(el("div", "upload-version-row", (up.name || up.id) + " v" + (up.version || "1.0.0") + " [" + (up.status || "pending") + "]"));
        });
        var logs = state.auditLogs.filter(function (l) {
          return l.actorUid === u.uid || l.targetId === u.uid;
        }).slice(0, 8);
        box.appendChild(el("p", "hint", "Recent activity (" + logs.length + ")"));
        logs.forEach(function (l) {
          box.appendChild(el("div", "upload-version-row", l.action + ": " + (l.details || l.targetId) + (l.at ? " (" + formatDate(l.at) + ")" : "")));
        });
        card.appendChild(box);
      }

      host.appendChild(card);
    });
  }

  function createPencilSvg() {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z");
    svg.appendChild(path);
    return svg;
  }

  function inflateDeflateRaw(payload) {
    if (typeof DecompressionStream === "undefined") {
      return Promise.reject(new Error("Browser lacks DecompressionStream."));
    }
    var stream = new Blob([payload]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(stream).arrayBuffer().then(function (buf) {
      return new Uint8Array(buf);
    });
  }

  function scoreApkIconPath(name) {
    var lower = name.toLowerCase();
    if (!/^res\/.*\.(png|webp|jpe?g)$/.test(lower) || /\.9\.png$/.test(lower)) {
      return -1;
    }
    var score = 0;
    if (/launcher|app_icon|ic_app/.test(lower)) {
      score += 1000;
    }
    if (/background|monochrome|notif|statusbar/.test(lower)) {
      score -= 600;
    }
    if (/foreground/.test(lower)) {
      score += 250;
    }
    if (lower.indexOf("xxxhdpi") !== -1) score += 500;
    else if (lower.indexOf("xxhdpi") !== -1) score += 400;
    else if (lower.indexOf("xhdpi") !== -1) score += 300;
    else if (lower.indexOf("hdpi") !== -1) score += 200;
    else if (lower.indexOf("mdpi") !== -1) score += 100;
    if (/\.png$/.test(lower)) score += 30;
    else if (/\.webp$/.test(lower)) score += 20;
    return score;
  }

  function extractApkIcons(apkFile) {
    var tailSize = Math.min(apkFile.size, 65560);
    return apkFile.slice(apkFile.size - tailSize, apkFile.size).arrayBuffer().then(function (tailBuf) {
      var tailBytes = new Uint8Array(tailBuf);
      var tailView = new DataView(tailBuf);
      var eocd = -1;
      for (var i = tailBytes.length - 22; i >= 0; i -= 1) {
        if (tailView.getUint32(i, true) === 0x06054b50) {
          eocd = i;
          break;
        }
      }
      if (eocd < 0) {
        return [];
      }
      var totalEntries = tailView.getUint16(eocd + 10, true);
      var cdSize = tailView.getUint32(eocd + 12, true);
      var cdOffset = tailView.getUint32(eocd + 16, true);
      if (!cdSize || cdOffset + cdSize > apkFile.size) {
        return [];
      }

      return apkFile.slice(cdOffset, cdOffset + cdSize).arrayBuffer().then(function (cdBuf) {
        var bytes = new Uint8Array(cdBuf);
        var view = new DataView(cdBuf);
        var decoder = new TextDecoder("utf-8");
        var offset = 0;
        var launcherHits = [];
        var fallbackHits = [];

        for (var idx = 0; idx < totalEntries && offset + 46 <= bytes.length; idx += 1) {
          if (view.getUint32(offset, true) !== 0x02014b50) {
            break;
          }
          var flags = view.getUint16(offset + 8, true);
          var method = view.getUint16(offset + 10, true);
          var compressedSize = view.getUint32(offset + 20, true);
          var uncompressedSize = view.getUint32(offset + 24, true);
          var nameLen = view.getUint16(offset + 28, true);
          var extraLen = view.getUint16(offset + 30, true);
          var commentLen = view.getUint16(offset + 32, true);
          var localOffset = view.getUint32(offset + 42, true);
          var name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
          offset += 46 + nameLen + extraLen + commentLen;

          if ((flags & 1) || (method !== 0 && method !== 8) || compressedSize <= 0 || compressedSize > 600000) {
            continue;
          }
          var score = scoreApkIconPath(name);
          if (score >= 1000) {
            launcherHits.push({
              name: name,
              method: method,
              compressedSize: compressedSize,
              localOffset: localOffset,
              score: score + Math.min(200, Math.round(uncompressedSize / 512))
            });
          } else if (score >= 0 && uncompressedSize >= 1024 && uncompressedSize <= 300000) {
            fallbackHits.push({
              name: name,
              method: method,
              compressedSize: compressedSize,
              localOffset: localOffset,
              score: score + Math.min(200, Math.round(uncompressedSize / 512))
            });
          }
        }

        var chosen = (launcherHits.length ? launcherHits : fallbackHits).sort(function (a, b) {
          return b.score - a.score;
        }).slice(0, 4);

        return Promise.all(chosen.map(function (entry) {
          var maxSliceEnd = Math.min(apkFile.size, entry.localOffset + 4096 + entry.compressedSize);
          return apkFile.slice(entry.localOffset, maxSliceEnd).arrayBuffer().then(function (lBuf) {
            var lBytes = new Uint8Array(lBuf);
            var lView = new DataView(lBuf);
            if (lBytes.length < 30 || lView.getUint32(0, true) !== 0x04034b50) {
              return null;
            }
            var lNameLen = lView.getUint16(26, true);
            var lExtraLen = lView.getUint16(28, true);
            var dataStart = 30 + lNameLen + lExtraLen;
            var payload = lBytes.subarray(dataStart, dataStart + entry.compressedSize);
            var rawPromise = entry.method === 0 ? Promise.resolve(payload) : inflateDeflateRaw(payload);
            return rawPromise.then(function (outBytes) {
              var lower = entry.name.toLowerCase();
              var mime = /\.webp$/.test(lower) ? "image/webp" : (/\.jpe?g$/.test(lower) ? "image/jpeg" : "image/png");
              var blobUrl = URL.createObjectURL(new Blob([outBytes], { type: mime }));
              return new Promise(function (resolve) {
                var img = new Image();
                img.onload = function () {
                  resolve({
                    name: entry.name.split("/").pop(),
                    path: entry.name,
                    blobUrl: blobUrl,
                    img: img,
                    width: img.naturalWidth || 0,
                    height: img.naturalHeight || 0
                  });
                };
                img.onerror = function () {
                  URL.revokeObjectURL(blobUrl);
                  resolve(null);
                };
                img.src = blobUrl;
              });
            });
          }).catch(function () {
            return null;
          });
        })).then(function (decoded) {
          return decoded.filter(function (item) {
            return item && item.width >= 32 && item.height >= 32;
          }).sort(function (a, b) {
            var aSq = Math.abs(a.width - a.height) <= 4 ? 1 : 0;
            var bSq = Math.abs(b.width - b.height) <= 4 ? 1 : 0;
            if (aSq !== bSq) return bSq - aSq;
            return (b.width * b.height) - (a.width * a.height);
          });
        });
      });
    }).catch(function () {
      return [];
    });
  }

  function createLogoCropper(options) {
    var opts = options || {};
    var box = el("div", "logo-cropper");
    var workspace = el("div", "logo-cropper-workspace");
    var stage = el("div", "logo-cropper-stage");
    var canvas = el("canvas", "logo-cropper-canvas");
    canvas.width = 336;
    canvas.height = 336;
    stage.appendChild(canvas);
    workspace.appendChild(stage);

    var controls = el("div", "logo-cropper-controls");
    var statusText = el("p", "hint", opts.initialUrl ? "Current logo loaded. Upload an APK or pick PNG/JPG to replace and crop." : "Upload an .apk above to auto-extract its icon, or choose a .png/.jpg file to crop.");

    var fileInput = el("input", "input");
    fileInput.type = "file";
    fileInput.accept = ".png,.jpg,.jpeg,.webp";

    var zoomWrap = el("label", "field");
    var zoomLabel = el("span", null, "Crop zoom: 1.00x (drag preview to position)");
    var zoomInput = el("input", "logo-cropper-zoom");
    zoomInput.type = "range";
    zoomInput.min = "1";
    zoomInput.max = "3";
    zoomInput.step = "0.05";
    zoomInput.value = "1";
    zoomInput.disabled = true;
    zoomWrap.appendChild(zoomLabel);
    zoomWrap.appendChild(zoomInput);

    var btnRow = el("div", "logo-cropper-actions");
    var centerBtn = el("button", "btn btn-ghost btn-small", "Center crop");
    centerBtn.type = "button";
    centerBtn.disabled = true;
    var clearCropBtn = el("button", "btn btn-ghost btn-small", "Clear logo");
    clearCropBtn.type = "button";
    btnRow.appendChild(centerBtn);
    btnRow.appendChild(clearCropBtn);

    controls.appendChild(fileInput);
    controls.appendChild(zoomWrap);
    controls.appendChild(btnRow);
    controls.appendChild(statusText);
    workspace.appendChild(controls);
    box.appendChild(workspace);

    var candidatesHost = el("div", "logo-cropper-thumbs");
    candidatesHost.hidden = true;
    box.appendChild(candidatesHost);

    var cropState = {
      img: null,
      dirty: false,
      existingUrl: opts.initialUrl || "",
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
      candidateUrls: [],
      dragging: false,
      dragStartX: 0,
      dragStartY: 0,
      originX: 0,
      originY: 0
    };

    function revokeCandidates() {
      cropState.candidateUrls.forEach(function (u) {
        try { URL.revokeObjectURL(u); } catch (e) {}
      });
      cropState.candidateUrls = [];
    }

    function drawPlaceholder(label) {
      var ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#e8eefc";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#1836b8";
      ctx.font = "700 22px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label || "NO LOGO", canvas.width / 2, canvas.height / 2);
    }

    function renderToContext(ctx, size) {
      ctx.clearRect(0, 0, size, size);
      if (!cropState.img) {
        return;
      }
      var img = cropState.img;
      var baseScale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
      var scale = baseScale * cropState.zoom;
      var drawW = img.naturalWidth * scale;
      var drawH = img.naturalHeight * scale;
      var maxX = Math.max(0, (drawW - size) / 2);
      var maxY = Math.max(0, (drawH - size) / 2);
      var clampedX = Math.max(-maxX, Math.min(maxX, cropState.offsetX * (size / canvas.width)));
      var clampedY = Math.max(-maxY, Math.min(maxY, cropState.offsetY * (size / canvas.height)));
      if (size === canvas.width) {
        cropState.offsetX = clampedX;
        cropState.offsetY = clampedY;
      }
      var x = (size - drawW) / 2 + clampedX;
      var y = (size - drawH) / 2 + clampedY;
      ctx.drawImage(img, x, y, drawW, drawH);
    }

    function redraw() {
      if (cropState.img) {
        zoomInput.disabled = false;
        centerBtn.disabled = false;
        renderToContext(canvas.getContext("2d"), canvas.width);
      } else {
        zoomInput.disabled = true;
        centerBtn.disabled = true;
        drawPlaceholder(cropState.existingUrl ? "CURRENT LOGO" : "NO LOGO");
      }
      zoomLabel.textContent = "Crop zoom: " + cropState.zoom.toFixed(2) + "x (drag preview to position)";
    }

    function loadExistingUrl(url) {
      cropState.existingUrl = url || "";
      cropState.img = null;
      cropState.dirty = false;
      redraw();
      if (!url) {
        return;
      }
      var preview = new Image();
      preview.crossOrigin = "anonymous";
      preview.onload = function () {
        if (!cropState.dirty && cropState.existingUrl === url) {
          cropState.img = preview;
          cropState.zoom = 1;
          cropState.offsetX = 0;
          cropState.offsetY = 0;
          redraw();
        }
      };
      preview.onerror = function () {
        drawPlaceholder("SAVED LOGO");
      };
      preview.src = url;
    }

    stage.addEventListener("pointerdown", function (e) {
      if (!cropState.img) {
        return;
      }
      cropState.dragging = true;
      cropState.dragStartX = e.clientX;
      cropState.dragStartY = e.clientY;
      cropState.originX = cropState.offsetX;
      cropState.originY = cropState.offsetY;
      if (stage.setPointerCapture) {
        stage.setPointerCapture(e.pointerId);
      }
    });

    stage.addEventListener("pointermove", function (e) {
      if (!cropState.dragging || !cropState.img) {
        return;
      }
      var rect = stage.getBoundingClientRect();
      var scaleFactor = rect.width ? (canvas.width / rect.width) : 2;
      cropState.offsetX = cropState.originX + (e.clientX - cropState.dragStartX) * scaleFactor;
      cropState.offsetY = cropState.originY + (e.clientY - cropState.dragStartY) * scaleFactor;
      cropState.dirty = true;
      redraw();
    });

    function endDrag() {
      cropState.dragging = false;
    }
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);

    zoomInput.addEventListener("input", function () {
      cropState.zoom = parseFloat(zoomInput.value) || 1;
      zoomInput.value = String(cropState.zoom);
      cropState.dirty = true;
      redraw();
    });

    centerBtn.addEventListener("click", function () {
      cropState.zoom = 1;
      cropState.offsetX = 0;
      cropState.offsetY = 0;
      zoomInput.value = "1";
      cropState.dirty = true;
      redraw();
    });

    clearCropBtn.addEventListener("click", function () {
      fileInput.value = "";
      revokeCandidates();
      clear(candidatesHost);
      candidatesHost.hidden = true;
      cropState.img = null;
      cropState.dirty = false;
      cropState.existingUrl = "";
      statusText.textContent = "Logo cleared. Pick a PNG/JPG or upload an APK to add one.";
      redraw();
    });

    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) {
        return;
      }
      if (!/\.(png|jpe?g|webp)$/i.test(file.name || "")) {
        fileInput.value = "";
        setStatus("Only .png, .jpg, or .webp images are allowed for logo cropping.", "error");
        return;
      }
      var objectUrl = URL.createObjectURL(file);
      revokeCandidates();
      cropState.candidateUrls.push(objectUrl);
      clear(candidatesHost);
      candidatesHost.hidden = true;
      var img = new Image();
      img.onload = function () {
        cropState.img = img;
        cropState.dirty = true;
        cropState.zoom = 1;
        cropState.offsetX = 0;
        cropState.offsetY = 0;
        zoomInput.value = "1";
        statusText.textContent = "Cropping " + file.name + " (" + img.naturalWidth + "x" + img.naturalHeight + "). Drag or zoom to adjust.";
        redraw();
      };
      img.onerror = function () {
        setStatus("Could not load selected image file.", "error");
      };
      img.src = objectUrl;
    });

    if (opts.initialUrl) {
      loadExistingUrl(opts.initialUrl);
    } else {
      redraw();
    }

    return {
      element: box,
      loadExistingUrl: loadExistingUrl,
      setApkCandidates: function (items) {
        revokeCandidates();
        clear(candidatesHost);
        if (!items || !items.length) {
          candidatesHost.hidden = true;
          statusText.textContent = "No raster icon found in this APK. Choose a .png or .jpg above to crop your logo.";
          return;
        }
        items.forEach(function (it) {
          cropState.candidateUrls.push(it.blobUrl);
        });
        function selectItem(item, activeBtn) {
          cropState.img = item.img;
          cropState.dirty = true;
          cropState.zoom = 1;
          cropState.offsetX = 0;
          cropState.offsetY = 0;
          zoomInput.value = "1";
          statusText.textContent = "Extracted from APK: " + item.name + " (" + item.width + "x" + item.height + "). Adjust crop or click Publish.";
          Array.prototype.forEach.call(candidatesHost.querySelectorAll(".logo-thumb-pick"), function (btn) {
            btn.classList.toggle("is-selected", btn === activeBtn);
          });
          redraw();
        }
        candidatesHost.hidden = false;
        items.forEach(function (item, index) {
          var pickBtn = el("button", "logo-thumb-pick" + (index === 0 ? " is-selected" : ""));
          pickBtn.type = "button";
          var thumb = el("img");
          thumb.src = item.blobUrl;
          thumb.alt = item.name;
          pickBtn.appendChild(thumb);
          pickBtn.appendChild(el("span", null, item.width + "x" + item.height));
          pickBtn.addEventListener("click", function () {
            selectItem(item, pickBtn);
          });
          candidatesHost.appendChild(pickBtn);
          if (index === 0) {
            selectItem(item, pickBtn);
          }
        });
      },
      hasNewCrop: function () {
        return Boolean(cropState.dirty && cropState.img);
      },
      getExistingUrl: function () {
        return cropState.existingUrl;
      },
      exportPngBlob: function () {
        if (!cropState.img) {
          return Promise.resolve(null);
        }
        var outCanvas = document.createElement("canvas");
        outCanvas.width = 512;
        outCanvas.height = 512;
        renderToContext(outCanvas.getContext("2d"), 512);
        return new Promise(function (resolve, reject) {
          if (typeof outCanvas.toBlob === "function") {
            outCanvas.toBlob(function (blob) {
              if (blob) {
                resolve(blob);
              } else {
                reject(new Error("Could not export cropped PNG."));
              }
            }, "image/png");
          } else {
            resolve(null);
          }
        });
      }
    };
  }

  function renderPublishAppTab(host) {
    var targetApp = state.publishTargetId
      ? state.apps.filter(function (a) { return a.id === state.publishTargetId; })[0] || null
      : null;

    host.appendChild(el("h2", null, targetApp ? "Release new version: " + targetApp.name : "Publish App"));

    if (targetApp) {
      var banner = el("div", "publish-context-bar");
      banner.appendChild(el("span", null, "Releasing next version for " + targetApp.name + " (" + targetApp.id + ")."));
      var resetTargetBtn = el("button", "btn btn-ghost btn-small", "Start new app");
      resetTargetBtn.type = "button";
      resetTargetBtn.addEventListener("click", function () {
        state.publishTargetId = "";
        renderWorkspace();
      });
      banner.appendChild(resetTargetBtn);
      host.appendChild(banner);
    }

    var form = el("form", "card panel upload-form");
    var fields = el("div", "upload-fields");

    function makeField(label, placeholder, value) {
      var f = el("label", "field");
      f.appendChild(el("span", null, label));
      var input = el("input", "input");
      input.placeholder = placeholder;
      input.value = value || "";
      f.appendChild(input);
      fields.appendChild(f);
      return input;
    }

    var nameInput = makeField("App name", "Keyflaw", targetApp ? targetApp.name : "");
    var idInput = makeField("App ID", "keyflaw", targetApp ? targetApp.id : "");
    var idTouched = Boolean(targetApp);
    idInput.addEventListener("input", function () {
      idTouched = idInput.value.trim().length > 0;
    });
    nameInput.addEventListener("input", function () {
      if (!idTouched && !targetApp) {
        idInput.value = slugify(nameInput.value);
      }
    });

    var orderInput = makeField("Featured order", "0", targetApp ? String(targetApp.featuredOrder || 0) : "0");
    orderInput.type = "number";

    var verInput = makeField("Version", targetApp && targetApp.versions && targetApp.versions[0] ? targetApp.versions[0].version : "1.0.0", "");
    var tagInput = makeField("Release tag", "v1.0.0", "");

    var urlField = el("label", "field upload-field-wide");
    urlField.appendChild(el("span", null, "Direct APK URL (GitHub Releases, MediaFire link, etc.)"));
    var urlInput = el("input", "input");
    urlInput.placeholder = "https://github.com/.../app.apk or https://www.mediafire.com/file/...";
    urlField.appendChild(urlInput);
    fields.appendChild(urlField);

    var apkField = el("div", "field upload-field-wide");
    apkField.appendChild(el("span", null, "Or upload .apk file (extracts app icon & streams to GitHub Releases)"));
    var apkPicker = el("div", "plugin-logo-picker");
    var apkInput = el("input", "input");
    apkInput.type = "file";
    apkInput.accept = ".apk";
    var removeApkBtn = el("button", "btn btn-ghost btn-small", "Remove APK");
    removeApkBtn.type = "button";
    removeApkBtn.hidden = true;
    apkPicker.appendChild(apkInput);
    apkPicker.appendChild(removeApkBtn);
    var apkHint = el("span", "hint", "Optional if providing a Direct APK URL. Max 100 MB via Worker.");
    apkField.appendChild(apkPicker);
    apkField.appendChild(apkHint);
    fields.appendChild(apkField);

    var descField = el("label", "field upload-field-wide");
    descField.appendChild(el("span", null, "Description"));
    var descInput = el("textarea", "textarea");
    descInput.rows = 2;
    descInput.value = targetApp ? (targetApp.description || "") : "";
    descField.appendChild(descInput);
    fields.appendChild(descField);

    var notesField = el("label", "field upload-field-wide");
    notesField.appendChild(el("span", null, "Changelog"));
    var notesInput = el("textarea", "textarea");
    notesInput.rows = 3;
    notesInput.placeholder = "What is new in this release...";
    notesField.appendChild(notesInput);
    fields.appendChild(notesField);

    form.appendChild(fields);

    var pinLabel = el("label", "check-field");
    var pinInput = el("input");
    pinInput.type = "checkbox";
    pinInput.checked = Boolean(targetApp && targetApp.featured);
    pinLabel.appendChild(pinInput);
    pinLabel.appendChild(el("span", null, "Pin to featured hero"));
    form.appendChild(pinLabel);

    var logoHeading = el("div", "field");
    logoHeading.appendChild(el("span", null, "App logo & crop editor (.png / .jpg or auto-extracted from .apk)"));
    var cropper = createLogoCropper({
      initialUrl: targetApp ? (targetApp.iconURL || "") : ""
    });
    logoHeading.appendChild(cropper.element);
    form.appendChild(logoHeading);

    removeApkBtn.addEventListener("click", function () {
      apkInput.value = "";
      removeApkBtn.hidden = true;
      apkHint.textContent = "APK removed (your cropped logo is preserved). Upload another .apk or use Direct APK URL.";
    });

    apkInput.addEventListener("change", function () {
      var file = apkInput.files && apkInput.files[0];
      if (!file) {
        removeApkBtn.hidden = true;
        apkHint.textContent = "Optional if providing a Direct APK URL. Max 100 MB via Worker.";
        return;
      }
      removeApkBtn.hidden = false;
      var mb = (file.size / (1024 * 1024)).toFixed(1);
      if (file.size > 100 * 1024 * 1024) {
        apkHint.textContent = "Selected APK is " + mb + " MB (over 100 MB Worker limit). Extracting logo now - click Remove APK and paste a Direct APK URL above.";
      } else {
        apkHint.textContent = "Selected " + file.name + " (" + mb + " MB). Scanning APK for icon...";
      }
      extractApkIcons(file).then(function (icons) {
        cropper.setApkCandidates(icons);
        if (file.size <= 100 * 1024 * 1024) {
          apkHint.textContent = icons.length
            ? "Selected " + file.name + " (" + mb + " MB). Extracted icon loaded into cropper below."
            : "Selected " + file.name + " (" + mb + " MB). No raster icon found inside APK - pick a PNG/JPG below if needed.";
        }
      });
    });

    var publishBtn = el("button", "btn btn-primary", "Publish");
    publishBtn.type = "submit";
    form.appendChild(publishBtn);

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var appName = nameInput.value.trim();
      var appId = slugify(idInput.value || appName);
      var version = verInput.value.trim();
      var tag = tagInput.value.trim() || ("v" + version);
      var changelog = notesInput.value.trim();
      var apkFile = apkInput.files && apkInput.files[0];
      var manualUrl = safeUrl(urlInput.value.trim());

      if (!appName) {
        setStatus("App name is required.", "error");
        return;
      }
      if (!version) {
        setStatus("Version is required.", "error");
        return;
      }
      if (!apkFile && !manualUrl) {
        setStatus("Choose an .apk file or enter a valid Direct APK URL.", "error");
        return;
      }
      if (apkFile && apkFile.size > 100 * 1024 * 1024 && !manualUrl) {
        setStatus("APK exceeds 100 MB Worker limit. Click Remove APK and paste a GitHub Release or MediaFire Direct APK URL.", "error");
        return;
      }
      var useApkUpload = Boolean(apkFile && !manualUrl);

      var existing = state.apps.filter(function (a) {
        return a.id === appId;
      })[0];
      var maxCode = 0;
      if (existing && Array.isArray(existing.versions)) {
        existing.versions.forEach(function (v) {
          maxCode = Math.max(maxCode, Number(v.versionCode) || 0);
        });
      }
      var nextVersionCode = maxCode + 1;

      runAction("Publishing " + appName + " v" + version, function () {
        setLoadingModal(true, "Preparing publish...", "Checking app metadata and icon...", 5);
        var finalIconUrl = cropper.getExistingUrl() || (existing && existing.iconURL) || "";

        var iconStep = Promise.resolve();
        if (cropper.hasNewCrop()) {
          iconStep = cropper.exportPngBlob().then(function (blob) {
            if (!blob) {
              return;
            }
            setLoadingModal(true, "Uploading app logo...", "Uploading cropped 512x512 PNG logo...", 15);
            var iconForm = new FormData();
            iconForm.append("file", blob, appId + ".png");
            iconForm.append("name", appId);
            return workerUploadWithProgress("/admin/upload-asset", iconForm, function (pct) {
              setLoadingModal(true, "Uploading app logo...", "Uploading cropped logo (" + pct + "%)", 10 + Math.round(pct * 0.2));
            }).then(function (res) {
              if (res && res.url) {
                finalIconUrl = res.url;
              }
            });
          });
        }

        return iconStep.then(function () {
          if (useApkUpload) {
            var mbLabel = (apkFile.size / (1024 * 1024)).toFixed(1) + " MB";
            setLoadingModal(true, "Uploading APK (0%)", "Sending " + apkFile.name + " (" + mbLabel + ") to GitHub Releases...", 0);
            var qs = new URLSearchParams({
              tag: tag,
              name: appName + " " + version,
              assetName: apkFile.name || (appId + "-" + version + ".apk"),
              body: changelog.slice(0, 1500)
            }).toString();
            return workerUploadWithProgress("/admin/release?" + qs, apkFile, function (pct) {
              setLoadingModal(
                true,
                pct >= 100 ? "Creating GitHub Release..." : "Uploading APK (" + pct + "%)",
                pct >= 100 ? "Attaching APK asset on GitHub (please wait)..." : "Sending " + apkFile.name + " (" + mbLabel + ")...",
                pct
              );
            }, "application/vnd.android.package-archive");
          }
          setLoadingModal(true, "Linking APK download...", "Saving release URL...", 80);
          return Promise.resolve({
            assetUrl: manualUrl,
            size: apkFile ? apkFile.size : 0
          });
        }).then(function (rel) {
          setLoadingModal(true, "Updating App Store...", "Writing version and rebuilding storefront catalog...", 92);
          var verDocId = slugify("v-" + version + "-" + nextVersionCode);
          var batch = db.batch();
          batch.set(db.collection("apps").doc(appId), {
            name: appName,
            iconURL: finalIconUrl ? safeUrl(finalIconUrl) : "",
            description: descInput.value.trim(),
            featured: pinInput.checked,
            featuredOrder: parseInt(orderInput.value, 10) || 0,
            downloadCount: existing ? Number(existing.downloadCount) || 0 : 0
          }, { merge: true });
          batch.set(db.collection("apps").doc(appId).collection("versions").doc(verDocId), {
            version: version,
            versionCode: nextVersionCode,
            changelog: changelog,
            releaseAssetURL: rel.assetUrl,
            size: Number(rel.size) || 0,
            releaseDate: firebase.firestore.FieldValue.serverTimestamp()
          });
          addAuditEntry(batch, "release", "app", appId, "Published v" + version + " (" + tag + ")");
          return batch.commit();
        }).then(rebuildCatalog).then(function () {
          setLoadingModal(true, "Published!", appName + " v" + version + " is live.", 100);
          state.publishTargetId = "";
          setStatus("Published " + appName + " v" + version + " and updated catalog.", "success");
        });
      });
    });

    host.appendChild(form);
  }

  function renderPublishedAppsTab(host) {
    host.appendChild(el("h2", null, "Published Apps (" + state.apps.length + ")"));
    if (!state.apps.length) {
      host.appendChild(el("div", "card panel", "No apps published yet. Use the Publish App tab to publish your first APK."));
      return;
    }

    state.apps.forEach(function (appItem) {
      var card = el("article", "card panel admin-item");
      var head = el("div", "published-app-head");
      var main = el("div", "published-app-main");
      if (appItem.iconURL) {
        var thumb = el("img", "published-app-thumb");
        thumb.src = appItem.iconURL;
        thumb.alt = "";
        main.appendChild(thumb);
      }
      var info = el("div", "admin-team-text");
      info.appendChild(el("strong", null, (appItem.name || appItem.id) + " (" + appItem.id + ")"));
      var latestVer = Array.isArray(appItem.versions) && appItem.versions[0] ? "v" + appItem.versions[0].version : "No versions";
      info.appendChild(el("span", "hint", latestVer + " | " + formatNumber(appItem.downloadCount || 0) + " downloads" + (appItem.featured ? " | Featured #" + (appItem.featuredOrder || 0) : "")));
      main.appendChild(info);
      head.appendChild(main);

      var actions = el("div", "published-app-actions");
      var isEditing = state.editingAppId === appItem.id;
      var editBtn = el("button", "btn btn-ghost btn-small icon-action-btn");
      editBtn.type = "button";
      editBtn.setAttribute("aria-label", "Edit app");
      editBtn.setAttribute("title", "Edit app details");
      editBtn.appendChild(createPencilSvg());
      editBtn.addEventListener("click", function () {
        state.editingAppId = isEditing ? "" : appItem.id;
        renderWorkspace();
      });
      actions.appendChild(editBtn);

      var releaseBtn = el("button", "btn btn-primary btn-small", "Release new version");
      releaseBtn.type = "button";
      releaseBtn.addEventListener("click", function () {
        state.publishTargetId = appItem.id;
        state.activeTab = "publish";
        renderWorkspace();
      });
      actions.appendChild(releaseBtn);
      head.appendChild(actions);
      card.appendChild(head);

      if (isEditing) {
        var editForm = el("form", "upload-form");
        var editFields = el("div", "upload-fields");

        function eField(label, val, type) {
          var f = el("label", "field");
          f.appendChild(el("span", null, label));
          var inp = el("input", "input");
          if (type) inp.type = type;
          inp.value = val || "";
          f.appendChild(inp);
          editFields.appendChild(f);
          return inp;
        }

        var eName = eField("App name", appItem.name || "");
        var eOrder = eField("Featured order", String(appItem.featuredOrder || 0), "number");

        var eDescField = el("label", "field upload-field-wide");
        eDescField.appendChild(el("span", null, "Description"));
        var eDesc = el("textarea", "textarea");
        eDesc.rows = 2;
        eDesc.value = appItem.description || "";
        eDescField.appendChild(eDesc);
        editFields.appendChild(eDescField);
        editForm.appendChild(editFields);

        var ePinLabel = el("label", "check-field");
        var ePin = el("input");
        ePin.type = "checkbox";
        ePin.checked = Boolean(appItem.featured);
        ePinLabel.appendChild(ePin);
        ePinLabel.appendChild(el("span", null, "Pin to featured hero"));
        editForm.appendChild(ePinLabel);

        var editCropper = createLogoCropper({ initialUrl: appItem.iconURL || "" });
        editForm.appendChild(editCropper.element);

        var editBtnRow = el("div", "plugin-actions");
        var saveEditBtn = el("button", "btn btn-primary btn-small", "Save changes");
        saveEditBtn.type = "submit";
        var cancelEditBtn = el("button", "btn btn-ghost btn-small", "Cancel");
        cancelEditBtn.type = "button";
        cancelEditBtn.addEventListener("click", function () {
          state.editingAppId = "";
          renderWorkspace();
        });
        var deleteAppBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Delete app");
        deleteAppBtn.type = "button";
        deleteAppBtn.addEventListener("click", function () {
          if (!window.confirm("Delete " + (appItem.name || appItem.id) + " and all its version records?")) {
            return;
          }
          runAction("Deleting app " + appItem.id, function () {
            var batch = db.batch();
            (appItem.versions || []).forEach(function (v) {
              if (v.id) {
                batch.delete(db.collection("apps").doc(appItem.id).collection("versions").doc(v.id));
              }
            });
            batch.delete(db.collection("apps").doc(appItem.id));
            addAuditEntry(batch, "delete", "app", appItem.id, "Deleted app listing");
            return batch.commit().then(rebuildCatalog).then(function () {
              state.editingAppId = "";
              setStatus("Deleted app " + (appItem.name || appItem.id) + ".", "success");
            });
          });
        });

        editBtnRow.appendChild(saveEditBtn);
        editBtnRow.appendChild(cancelEditBtn);
        editBtnRow.appendChild(deleteAppBtn);
        editForm.appendChild(editBtnRow);

        editForm.addEventListener("submit", function (event) {
          event.preventDefault();
          var nextName = eName.value.trim();
          if (!nextName) {
            setStatus("App name is required.", "error");
            return;
          }
          runAction("Updating " + nextName, function () {
            var iconUrl = editCropper.getExistingUrl();
            var iconTask = Promise.resolve();
            if (editCropper.hasNewCrop()) {
              setLoadingModal(true, "Uploading app logo...", "Uploading cropped PNG logo...", 25);
              iconTask = editCropper.exportPngBlob().then(function (blob) {
                if (!blob) return;
                var fd = new FormData();
                fd.append("file", blob, appItem.id + ".png");
                fd.append("name", appItem.id);
                return workerUploadWithProgress("/admin/upload-asset", fd, function (pct) {
                  setLoadingModal(true, "Uploading app logo...", "Uploading (" + pct + "%)", Math.max(15, pct));
                }).then(function (res) {
                  if (res && res.url) {
                    iconUrl = res.url;
                  }
                });
              });
            }
            return iconTask.then(function () {
              var batch = db.batch();
              batch.set(db.collection("apps").doc(appItem.id), {
                name: nextName,
                iconURL: iconUrl ? safeUrl(iconUrl) : "",
                description: eDesc.value.trim(),
                featured: ePin.checked,
                featuredOrder: parseInt(eOrder.value, 10) || 0,
                downloadCount: Number(appItem.downloadCount) || 0
              }, { merge: true });
              addAuditEntry(batch, "edit", "app", appItem.id, "Updated app details for " + nextName);
              return batch.commit();
            }).then(rebuildCatalog).then(function () {
              state.editingAppId = "";
              setStatus("Updated " + nextName + ".", "success");
            });
          });
        });

        card.appendChild(editForm);
      }

      if (Array.isArray(appItem.versions) && appItem.versions.length) {
        var vList = el("div", "upload-versions");
        appItem.versions.forEach(function (v) {
          var vRow = el("div", "upload-version-row admin-candidate-row");
          var vMeta = el("div", "admin-team-text");
          vMeta.appendChild(el("strong", null, "v" + v.version + " (build " + (v.versionCode || 0) + ")"));
          vMeta.appendChild(el("span", "hint", v.changelog || "No changelog"));
          vRow.appendChild(vMeta);

          var vBtns = el("div", "published-app-actions");
          var linkUrl = safeUrl(v.releaseAssetURL || "");
          if (linkUrl) {
            var apkLink = el("a", "btn btn-ghost btn-small", "APK link");
            apkLink.href = linkUrl;
            apkLink.target = "_blank";
            apkLink.rel = "noopener noreferrer";
            vBtns.appendChild(apkLink);
          }
          if (isEditing && v.id) {
            var delVerBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Delete version");
            delVerBtn.type = "button";
            delVerBtn.addEventListener("click", function () {
              if (!window.confirm("Delete version v" + v.version + " from " + (appItem.name || appItem.id) + "?")) {
                return;
              }
              runAction("Deleting v" + v.version, function () {
                var batch = db.batch();
                batch.delete(db.collection("apps").doc(appItem.id).collection("versions").doc(v.id));
                addAuditEntry(batch, "delete", "app_version", appItem.id, "Deleted app version v" + v.version);
                return batch.commit().then(rebuildCatalog).then(function () {
                  setStatus("Deleted v" + v.version + ".", "success");
                });
              });
            });
            vBtns.appendChild(delVerBtn);
          }
          vRow.appendChild(vBtns);
          vList.appendChild(vRow);
        });
        card.appendChild(vList);
      }

      host.appendChild(card);
    });
  }

  function renderAdminsTab(host) {
    if (!state.isOwner) {
      host.appendChild(el("div", "card panel", "Owner access required."));
      return;
    }

    var userByUid = {};
    state.users.forEach(function (u) {
      userByUid[u.uid] = u;
    });

    host.appendChild(el("h2", null, "Admin team (" + state.admins.length + ")"));
    state.admins.forEach(function (adm) {
      var isOwnerEntry = adm.role === "owner" || adm.uid === state.user.uid;
      var matchedUser = userByUid[adm.uid] || null;
      var resolvedEmail = adm.email || (matchedUser && matchedUser.email) || (adm.uid === state.user.uid ? state.user.email || "" : "");
      var resolvedName = adm.displayName || (matchedUser && matchedUser.displayName) || (adm.uid === state.user.uid ? state.user.displayName || "" : "");
      var card = el("div", "card panel featured-row");
      var info = el("div", "featured-row-info");
      info.appendChild(el("span", "chip chip-small " + (isOwnerEntry ? "chip-accent" : "chip-status-approved"), isOwnerEntry ? "Owner" : "Admin"));
      var textWrap = el("div", "admin-team-text");
      textWrap.appendChild(el("strong", null, resolvedName || resolvedEmail || adm.uid));
      textWrap.appendChild(el("span", "hint", "Email: " + (resolvedEmail || "Not available") + " | UID: " + adm.uid));
      info.appendChild(textWrap);
      card.appendChild(info);

      if (!isOwnerEntry) {
        var removeBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Remove admin");
        removeBtn.type = "button";
        removeBtn.addEventListener("click", function () {
          if (!window.confirm("Remove admin access for " + (resolvedName || resolvedEmail || adm.uid) + "?")) {
            return;
          }
          runAction("Removing admin", function () {
            var batch = db.batch();
            batch.delete(db.collection("admins").doc(adm.uid));
            addAuditEntry(batch, "admin_remove", "admin", adm.uid, "Removed admin " + (resolvedEmail || adm.uid));
            return batch.commit().then(function () {
              setStatus("Removed admin access for " + (resolvedName || resolvedEmail || adm.uid) + ".", "success");
            });
          });
        });
        card.appendChild(removeBtn);
      }
      host.appendChild(card);
    });

    host.appendChild(el("h2", null, "Add admin from signed-in users"));
    var searchCard = el("div", "card panel admin-picker");
    var searchField = el("label", "field");
    searchField.appendChild(el("span", null, "Search users by email or name"));
    var userSearch = el("input", "input");
    userSearch.type = "search";
    userSearch.placeholder = "Type email or display name";
    userSearch.value = state.adminUserQuery;
    searchField.appendChild(userSearch);
    searchCard.appendChild(searchField);
    var candidatesHost = el("div", "upload-versions");

    function renderCandidates() {
      clear(candidatesHost);
      var adminIds = {};
      state.admins.forEach(function (a) { adminIds[a.uid] = true; });
      var q = state.adminUserQuery.trim().toLowerCase();
      var candidates = state.users.filter(function (u) {
        if (adminIds[u.uid]) return false;
        if (!q) return true;
        return [u.displayName, u.email, u.uid].join(" ").toLowerCase().indexOf(q) !== -1;
      }).slice(0, 10);

      if (!candidates.length) {
        candidatesHost.appendChild(el("p", "hint", "No matching non-admin users found."));
        return;
      }
      candidates.forEach(function (u) {
        var row = el("div", "upload-version-row admin-candidate-row");
        var meta = el("div", "admin-team-text");
        meta.appendChild(el("strong", null, u.displayName || "Keyflaw user"));
        meta.appendChild(el("span", "hint", (u.email || "No email") + " | " + u.uid));
        row.appendChild(meta);
        var addBtn = el("button", "btn btn-primary btn-small", "Make admin");
        addBtn.type = "button";
        addBtn.addEventListener("click", function () {
          runAction("Promoting user to admin", function () {
            var batch = db.batch();
            batch.set(db.collection("admins").doc(u.uid), {
              active: true,
              role: "admin",
              email: u.email || "",
              displayName: u.displayName || "",
              addedBy: state.user.uid,
              addedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            addAuditEntry(batch, "admin_add", "admin", u.uid, "Promoted " + (u.email || u.uid) + " to admin");
            return batch.commit().then(function () {
              setStatus((u.displayName || u.email || u.uid) + " is now an admin.", "success");
            });
          });
        });
        row.appendChild(addBtn);
        candidatesHost.appendChild(row);
      });
    }

    renderCandidates();
    userSearch.addEventListener("input", function () {
      state.adminUserQuery = userSearch.value;
      renderCandidates();
    });
    searchCard.appendChild(candidatesHost);
    host.appendChild(searchCard);

    host.appendChild(el("h2", null, "Add admin by UID"));
    var uidForm = el("form", "card panel upload-form");
    var uidFields = el("div", "upload-fields");
    var uidField = el("label", "field");
    uidField.appendChild(el("span", null, "Firebase User UID"));
    var uidInput = el("input", "input");
    uidInput.placeholder = "Paste Firebase UID";
    uidField.appendChild(uidInput);
    uidFields.appendChild(uidField);

    var emailField = el("label", "field");
    emailField.appendChild(el("span", null, "Label or email (optional)"));
    var emailInput = el("input", "input");
    emailInput.placeholder = "moderator@example.com";
    emailField.appendChild(emailInput);
    uidFields.appendChild(emailField);
    uidForm.appendChild(uidFields);

    var addUidBtn = el("button", "btn btn-primary btn-small", "Add admin");
    addUidBtn.type = "submit";
    uidForm.appendChild(addUidBtn);
    uidForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var uid = uidInput.value.trim();
      var label = emailInput.value.trim();
      if (!uid || uid.length < 6) {
        setStatus("Enter a valid Firebase User UID.", "error");
        return;
      }
      if (uid === state.user.uid) {
        setStatus("You are already the Owner.", "error");
        return;
      }
      runAction("Adding admin " + uid, function () {
        var known = userByUid[uid];
        var profilePromise = known ? Promise.resolve(known) : db.collection("users").doc(uid).get().then(function (snap) {
          return snap.exists ? snap.data() : null;
        }).catch(function () {
          return null;
        });
        return profilePromise.then(function (profile) {
          var finalEmail = (label && label.indexOf("@") !== -1 ? label : "") || (profile && profile.email) || label || "";
          var finalName = (profile && profile.displayName) || label || "";
          var batch = db.batch();
          batch.set(db.collection("admins").doc(uid), {
            active: true,
            role: "admin",
            email: finalEmail,
            displayName: finalName,
            addedBy: state.user.uid,
            addedAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          addAuditEntry(batch, "admin_add", "admin", uid, "Added admin " + (finalEmail || finalName || uid));
          return batch.commit().then(function () {
            uidInput.value = "";
            emailInput.value = "";
            setStatus("Added admin " + (finalEmail || finalName || uid) + ".", "success");
          });
        });
      });
    });
    host.appendChild(uidForm);
  }

  function renderWorkspace() {
    var workspace = document.querySelector("[data-admin-workspace]");
    var body = document.querySelector("[data-admin-body]");
    if (!workspace || !body) {
      return;
    }

    workspace.hidden = !state.user || !state.isAdmin;
    if (!state.user || !state.isAdmin) {
      clear(body);
      return;
    }

    if (state.activeTab === "admins" && !state.isOwner) {
      state.activeTab = "review";
    }

    renderTabs();
    clear(body);
    if (!state.loaded) {
      body.appendChild(el("div", "card panel", "Loading admin workspace..."));
      return;
    }

    if (state.activeTab === "review") {
      renderReviewTab(body);
    } else if (state.activeTab === "reports") {
      renderReportsTab(body);
    } else if (state.activeTab === "reviews") {
      renderReviewsTab(body);
    } else if (state.activeTab === "featured") {
      renderFeaturedTab(body);
    } else if (state.activeTab === "users") {
      renderUsersTab(body);
    } else if (state.activeTab === "publish") {
      renderPublishAppTab(body);
    } else if (state.activeTab === "published") {
      renderPublishedAppsTab(body);
    } else if (state.activeTab === "admins") {
      renderAdminsTab(body);
    }
  }

  function init() {
    var cancelLoadingBtn = document.querySelector("[data-admin-loading-cancel]");
    if (cancelLoadingBtn) {
      cancelLoadingBtn.addEventListener("click", function () {
        if (activeUploadXhr) {
          activeUploadXhr.abort();
        }
        setLoadingModal(false);
      });
    }

    var refreshBtn = document.querySelector("[data-admin-refresh]");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", function () {
        if (state.busy) {
          return;
        }
        state.busy = true;
        setStatus("Refreshing admin data...", "");
        loadAllData().then(function () {
          setStatus("Admin data refreshed.", "success");
        }).catch(function (error) {
          setStatus(error && error.message ? error.message : "Could not refresh admin data.", "error");
        }).finally(function () {
          state.busy = false;
        });
      });
    }

    function sync(detail) {
      var current = detail || (window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null);
      state.user = current && current.user ? current.user : null;
      state.isAdmin = Boolean(current && current.isAdmin);
      state.isOwner = Boolean(current && current.isOwner);
      if (!state.user || !state.isAdmin) {
        state.loaded = false;
        setStatus("", "");
        renderWorkspace();
        return;
      }
      renderWorkspace();
      loadAllData();
    }

    document.addEventListener("keyflaw:auth", function (event) {
      sync(event.detail);
    });
    sync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
