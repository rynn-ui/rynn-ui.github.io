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
    { id: "review", label: "Review queue" },
    { id: "reports", label: "Reports" },
    { id: "reviews", label: "Reviews" },
    { id: "featured", label: "Featured" },
    { id: "users", label: "Users" },
    { id: "activity", label: "Activity" },
    { id: "apps", label: "Apps" },
    { id: "admins", label: "Admins", ownerOnly: true }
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
      state.isOwner ? db.collection("admins").get() : Promise.resolve({ docs: [] })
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

      state.users = results[4].docs.map(function (d) {
        return Object.assign({ uid: d.id }, d.data());
      });

      state.auditLogs = results[5].docs.map(function (d) {
        return Object.assign({ id: d.id }, d.data());
      }).sort(function (a, b) {
        var aT = toDate(a.at);
        var bT = toDate(b.at);
        return (bT ? bT.getTime() : 0) - (aT ? aT.getTime() : 0);
      });

      state.admins = results[6].docs.map(function (d) {
        return Object.assign({ uid: d.id }, d.data());
      }).sort(function (a, b) {
        if ((a.role === "owner") !== (b.role === "owner")) {
          return a.role === "owner" ? -1 : 1;
        }
        return (a.displayName || a.email || a.uid).localeCompare(b.displayName || b.email || b.uid);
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
        }))
      ]).then(function (extra) {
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

    TABS.forEach(function (tab) {
      if (tab.ownerOnly && !state.isOwner) {
        return;
      }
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
      host.appendChild(btn);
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

    var shotField = el("label", "field");
    shotField.appendChild(el("span", null, "Screenshot URL"));
    var shotInput = el("input", "input");
    shotInput.value = plugin.screenshotURL || "";
    shotField.appendChild(shotInput);
    editGrid.appendChild(shotField);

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

    function editedFields() {
      var rawShot = shotInput.value.trim();
      if (rawShot && !safeUrl(rawShot)) {
        throw new Error("Screenshot URL must start with http:// or https://.");
      }
      return {
        name: nameInput.value.trim() || plugin.name,
        author: authorInput.value.trim() || plugin.author,
        tags: parseTags(tagsInput.value),
        screenshotURL: rawShot ? safeUrl(rawShot) : "",
        description: descInput.value.trim().slice(0, 2000)
      };
    }

    var actions = el("div", "plugin-actions");
    if (isPending || plugin.status !== "approved") {
      var acceptBtn = el("button", "btn btn-primary btn-small", "Accept");
      acceptBtn.type = "button";
      acceptBtn.addEventListener("click", function () {
        runAction("Approving " + plugin.id, function () {
          var updates = Object.assign(editedFields(), {
            status: "approved",
            rejectReason: "",
            reviewedAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          var batch = db.batch();
          batch.update(db.collection("plugins").doc(plugin.id), updates);
          if (plugin.uploaderUid) {
            batch.delete(db.collection("pendingUploads").doc(plugin.uploaderUid));
          }
          addAuditEntry(batch, "approve", "plugin", plugin.id, "Approved v" + (plugin.version || "1.0.0"));
          return batch.commit().then(rebuildCatalog).then(function () {
            setStatus("Approved " + updates.name + " and updated catalog.", "success");
          });
        });
      });
      actions.appendChild(acceptBtn);
    }

    var saveBtn = el("button", "btn btn-ghost btn-small", "Save metadata");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", function () {
      runAction("Saving " + plugin.id, function () {
        var updates = editedFields();
        var batch = db.batch();
        batch.update(db.collection("plugins").doc(plugin.id), updates);
        addAuditEntry(batch, "edit", "plugin", plugin.id, "Updated listing metadata");
        return batch.commit().then(rebuildCatalog).then(function () {
          setStatus("Saved metadata for " + updates.name + ".", "success");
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

  function renderActivityTab(host) {
    var totalDownloads = state.plugins.reduce(function (s, p) {
      return s + (Number(p.downloadCount) || 0);
    }, 0) + state.apps.reduce(function (s, a) {
      return s + (Number(a.downloadCount) || 0);
    }, 0);
    var approvedCount = state.plugins.filter(function (p) {
      return p.status === "approved";
    }).length;
    var bannedCount = state.users.filter(function (u) {
      return Boolean(u.banned);
    }).length;

    var stats = el("div", "grid-3");
    [
      ["Approved plugins", formatNumber(approvedCount)],
      ["Total downloads", formatNumber(totalDownloads)],
      ["Users / Banned", formatNumber(state.users.length) + " / " + formatNumber(bannedCount)]
    ].forEach(function (pair) {
      var s = el("div", "card panel");
      s.appendChild(el("span", "hint", pair[0]));
      s.appendChild(el("h3", null, pair[1]));
      stats.appendChild(s);
    });
    host.appendChild(stats);

    var head = el("div", "admin-subhead");
    head.appendChild(el("h2", null, "Audit log (" + state.auditLogs.length + ")"));
    var filter = el("select", "select admin-inline-select");
    ["all", "login", "upload", "approve", "reject", "edit", "delete", "feature", "ban", "unban", "release"].forEach(function (act) {
      var o = el("option", null, act);
      o.value = act;
      o.selected = state.auditFilter === act;
      filter.appendChild(o);
    });
    filter.addEventListener("change", function () {
      state.auditFilter = filter.value;
      renderWorkspace();
    });
    head.appendChild(filter);
    host.appendChild(head);

    var rows = state.auditLogs.filter(function (l) {
      return state.auditFilter === "all" || l.action === state.auditFilter;
    });
    if (!rows.length) {
      host.appendChild(el("div", "card panel", "No matching audit events."));
      return;
    }

    rows.forEach(function (entry) {
      var card = el("div", "card panel audit-row");
      var chips = el("div", "plugin-chips");
      chips.appendChild(el("span", "chip chip-small", entry.action || "action"));
      if (entry.targetType) {
        chips.appendChild(el("span", "chip chip-small", entry.targetType + ": " + (entry.targetId || "")));
      }
      card.appendChild(chips);
      if (entry.details) {
        card.appendChild(el("p", null, entry.details));
      }
      card.appendChild(el("p", "hint", (entry.actorName || entry.actorUid || "system") + (entry.at ? " | " + formatDate(entry.at) : "")));
      host.appendChild(card);
    });
  }

  function renderAppsTab(host) {
    host.appendChild(el("h2", null, "Create or edit app"));
    var appForm = el("form", "card panel upload-form");
    var fields = el("div", "upload-fields");

    function makeInput(label, placeholder, value) {
      var f = el("label", "field");
      f.appendChild(el("span", null, label));
      var input = el("input", "input");
      input.placeholder = placeholder;
      input.value = value || "";
      f.appendChild(input);
      fields.appendChild(f);
      return input;
    }

    var idInput = makeInput("App ID", "keyflaw", "");
    var nameInput = makeInput("App name", "Keyflaw", "");
    var orderInput = makeInput("Featured order", "1", "0");
    orderInput.type = "number";
    var uploadedIconURL = "";
    var iconUploadPromise = null;

    var iconUploadField = el("label", "field");
    iconUploadField.appendChild(el("span", null, "App icon (.png or .jpg)"));
    var iconFileInput = el("input", "input");
    iconFileInput.type = "file";
    iconFileInput.accept = ".png,.jpg,.jpeg";
    var iconHint = el("span", "hint", "Optional. PNG or JPG up to 2 MB.");
    iconFileInput.addEventListener("change", function () {
      var file = iconFileInput.files && iconFileInput.files[0];
      if (!file) {
        return;
      }
      if (!/\.(png|jpe?g)$/i.test(file.name || "")) {
        iconFileInput.value = "";
        setStatus("Only .png or .jpg images are allowed.", "error");
        return;
      }
      var assetName = slugify(idInput.value || nameInput.value || "app-icon");
      iconHint.textContent = "Uploading " + file.name + "...";
      setStatus("Uploading icon...", "");
      var formData = new FormData();
      formData.append("file", file);
      formData.append("name", assetName);
      iconUploadPromise = workerFetch("/admin/upload-asset", {
        method: "POST",
        body: formData
      }).then(function (res) {
        if (res && res.url) {
          uploadedIconURL = res.url;
          iconHint.textContent = "Uploaded: " + file.name;
        }
        setStatus("Icon uploaded. Click Save app to apply.", "success");
      }).catch(function (error) {
        iconHint.textContent = "Upload failed. Try again.";
        setStatus(error && error.message ? error.message : "Icon upload failed.", "error");
      }).finally(function () {
        iconUploadPromise = null;
      });
    });
    iconUploadField.appendChild(iconFileInput);
    iconUploadField.appendChild(iconHint);
    fields.appendChild(iconUploadField);

    var descField = el("label", "field upload-field-wide");
    descField.appendChild(el("span", null, "Description"));
    var descInput = el("textarea", "textarea");
    descInput.rows = 2;
    descField.appendChild(descInput);
    fields.appendChild(descField);
    appForm.appendChild(fields);

    var pinLabel = el("label", "check-field");
    var pinInput = el("input");
    pinInput.type = "checkbox";
    pinLabel.appendChild(pinInput);
    pinLabel.appendChild(el("span", null, "Pin to featured hero"));
    appForm.appendChild(pinLabel);

    var saveAppBtn = el("button", "btn btn-primary btn-small", "Save app");
    saveAppBtn.type = "submit";
    appForm.appendChild(saveAppBtn);

    appForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var appId = slugify(idInput.value || nameInput.value);
      var appName = nameInput.value.trim();
      if (!appName) {
        setStatus("App name is required.", "error");
        return;
      }
      runAction("Saving app " + appId, function () {
        return Promise.resolve(iconUploadPromise).then(function () {
          var existing = state.apps.filter(function (a) {
            return a.id === appId;
          })[0];
          var finalIcon = uploadedIconURL || (existing && existing.iconURL) || "";
          var batch = db.batch();
          batch.set(db.collection("apps").doc(appId), {
            name: appName,
            iconURL: finalIcon ? safeUrl(finalIcon) : "",
            description: descInput.value.trim(),
            featured: pinInput.checked,
            featuredOrder: parseInt(orderInput.value, 10) || 0,
            downloadCount: existing ? Number(existing.downloadCount) || 0 : 0
          }, { merge: true });
          addAuditEntry(batch, "edit", "app", appId, "Saved app listing " + appName);
          return batch.commit().then(rebuildCatalog).then(function () {
            setStatus("Saved app " + appName + ".", "success");
          });
        });
      });
    });
    host.appendChild(appForm);

    host.appendChild(el("h2", null, "Published apps (" + state.apps.length + ")"));
    if (!state.apps.length) {
      host.appendChild(el("div", "card panel", "No apps created yet. Create one above to publish APK releases."));
      return;
    }

    state.apps.forEach(function (appItem) {
      var card = el("article", "card panel admin-item");
      var head = el("div", "upload-item-head");
      head.appendChild(el("h3", null, appItem.name + " (" + appItem.id + ")"));
      var editBtn = el("button", "btn btn-ghost btn-small", "Load into editor");
      editBtn.type = "button";
      editBtn.addEventListener("click", function () {
        idInput.value = appItem.id;
        nameInput.value = appItem.name || "";
        uploadedIconURL = appItem.iconURL || "";
        iconFileInput.value = "";
        iconHint.textContent = uploadedIconURL ? "Current icon loaded. Choose a file to replace it." : "Optional. PNG or JPG up to 2 MB.";
        orderInput.value = String(appItem.featuredOrder || 0);
        descInput.value = appItem.description || "";
        pinInput.checked = Boolean(appItem.featured);
        appForm.scrollIntoView({ behavior: "smooth" });
      });
      head.appendChild(editBtn);
      card.appendChild(head);

      var verForm = el("form", "upload-fields");
      function vField(label, placeholder, value) {
        var f = el("label", "field");
        f.appendChild(el("span", null, label));
        var inp = el("input", "input");
        inp.placeholder = placeholder;
        inp.value = value || "";
        f.appendChild(inp);
        verForm.appendChild(f);
        return inp;
      }

      var verInput = vField("Version", "1.5.0", "");
      var codeInput = vField("Version code", "15", "");
      codeInput.type = "number";
      var tagInput = vField("Release tag", "v1.5.0", "");
      var urlInput = vField("Direct APK URL (optional if uploading file)", "https://github.com/.../app.apk", "");

      var fileField = el("label", "field upload-field-wide");
      fileField.appendChild(el("span", null, "APK file (uploads to GitHub Releases via Worker)"));
      var apkInput = el("input", "input");
      apkInput.type = "file";
      apkInput.accept = ".apk";
      fileField.appendChild(apkInput);
      verForm.appendChild(fileField);

      var notesField = el("label", "field upload-field-wide");
      notesField.appendChild(el("span", null, "Changelog"));
      var notesInput = el("textarea", "textarea");
      notesInput.rows = 2;
      notesField.appendChild(notesInput);
      verForm.appendChild(notesField);

      var pubBtn = el("button", "btn btn-primary btn-small", "Publish version");
      pubBtn.type = "submit";
      verForm.appendChild(pubBtn);

      verForm.addEventListener("submit", function (event) {
        event.preventDefault();
        var version = verInput.value.trim();
        var versionCode = parseInt(codeInput.value, 10) || 1;
        var tag = tagInput.value.trim() || ("v" + version);
        var changelog = notesInput.value.trim();
        var file = apkInput.files && apkInput.files[0];
        var manualUrl = urlInput.value.trim();

        if (!version) {
          setStatus("Version is required.", "error");
          return;
        }
        if (!file && !safeUrl(manualUrl)) {
          setStatus("Choose an .apk file to upload or enter a valid release asset URL.", "error");
          return;
        }

        runAction("Publishing " + appItem.name + " v" + version, function () {
          var uploadStep;
          if (file) {
            var formData = new FormData();
            formData.append("file", file);
            formData.append("tag", tag);
            formData.append("name", appItem.name + " " + version);
            formData.append("body", changelog);
            uploadStep = workerFetch("/admin/release", {
              method: "POST",
              body: formData
            });
          } else {
            uploadStep = Promise.resolve({
              assetUrl: safeUrl(manualUrl),
              size: 0
            });
          }

          return uploadStep.then(function (rel) {
            var verDocId = slugify("v-" + version + "-" + versionCode);
            var batch = db.batch();
            batch.set(db.collection("apps").doc(appItem.id).collection("versions").doc(verDocId), {
              version: version,
              versionCode: versionCode,
              changelog: changelog,
              releaseAssetURL: rel.assetUrl,
              size: Number(rel.size) || 0,
              releaseDate: firebase.firestore.FieldValue.serverTimestamp()
            });
            addAuditEntry(batch, "release", "app", appItem.id, "Published v" + version + " (" + tag + ")");
            return batch.commit();
          }).then(rebuildCatalog).then(function () {
            setStatus("Published " + appItem.name + " v" + version + " and updated catalog.", "success");
          });
        });
      });

      card.appendChild(verForm);

      if (Array.isArray(appItem.versions) && appItem.versions.length) {
        var vList = el("div", "upload-versions");
        appItem.versions.forEach(function (v) {
          vList.appendChild(el("div", "upload-version-row", "v" + v.version + " (code " + (v.versionCode || 0) + ") - " + (v.changelog || "No changelog")));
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

    host.appendChild(el("h2", null, "Admin team (" + state.admins.length + ")"));
    state.admins.forEach(function (adm) {
      var isOwnerEntry = adm.role === "owner" || adm.uid === state.user.uid;
      var card = el("div", "card panel featured-row");
      var info = el("div", "featured-row-info");
      info.appendChild(el("span", "chip chip-small " + (isOwnerEntry ? "chip-accent" : "chip-status-approved"), isOwnerEntry ? "Owner" : "Admin"));
      var textWrap = el("div", "admin-team-text");
      textWrap.appendChild(el("strong", null, adm.displayName || adm.email || adm.uid));
      textWrap.appendChild(el("span", "hint", (adm.email ? adm.email + " | " : "") + "UID: " + adm.uid));
      info.appendChild(textWrap);
      card.appendChild(info);

      if (!isOwnerEntry) {
        var removeBtn = el("button", "btn btn-ghost btn-small btn-danger-outline", "Remove admin");
        removeBtn.type = "button";
        removeBtn.addEventListener("click", function () {
          if (!window.confirm("Remove admin access for " + (adm.displayName || adm.email || adm.uid) + "?")) {
            return;
          }
          runAction("Removing admin", function () {
            var batch = db.batch();
            batch.delete(db.collection("admins").doc(adm.uid));
            addAuditEntry(batch, "admin_remove", "admin", adm.uid, "Removed admin " + (adm.email || adm.uid));
            return batch.commit().then(function () {
              setStatus("Removed admin access for " + (adm.displayName || adm.uid) + ".", "success");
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
        var batch = db.batch();
        batch.set(db.collection("admins").doc(uid), {
          active: true,
          role: "admin",
          email: label,
          displayName: label,
          addedBy: state.user.uid,
          addedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        addAuditEntry(batch, "admin_add", "admin", uid, "Added admin " + (label || uid));
        return batch.commit().then(function () {
          uidInput.value = "";
          emailInput.value = "";
          setStatus("Added admin " + (label || uid) + ".", "success");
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
    } else if (state.activeTab === "activity") {
      renderActivityTab(body);
    } else if (state.activeTab === "apps") {
      renderAppsTab(body);
    } else if (state.activeTab === "admins") {
      renderAdminsTab(body);
    }
  }

  function init() {
    var refreshBtn = document.querySelector("[data-admin-refresh]");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", function () {
        runAction("Refreshing admin data", function () {
          return Promise.resolve();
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
