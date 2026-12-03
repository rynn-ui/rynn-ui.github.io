(function () {
  "use strict";

  var config = window.FIREBASE_CONFIG;
  if (!config || !window.firebase) {
    return;
  }

  var app;
  try {
    app = firebase.apps && firebase.apps.length ? firebase.app() : firebase.initializeApp(config);
  } catch (error) {
    return;
  }

  var auth = firebase.auth();
  var db = firebase.firestore();
  var state = {
    user: null,
    profile: null,
    isAdmin: false,
    isOwner: false,
    ready: false,
    busy: false
  };
  var accountOpen = false;

  var ICONS = {
    person: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>'
  };

  function setText(nodes, value) {
    nodes.forEach(function (node) {
      node.textContent = value;
    });
  }

  function setMessage(message, isError) {
    var nodes = document.querySelectorAll("[data-auth-message]");
    nodes.forEach(function (node) {
      node.textContent = message || "";
      node.classList.toggle("is-error", Boolean(isError));
    });
    var toast = document.querySelector("[data-auth-toast]");
    if (!nodes.length) {
      if (!message) {
        if (toast) {
          toast.remove();
        }
        return;
      }
      if (!toast) {
        toast = document.createElement("div");
        toast.className = "notice-box" + (isError ? " is-danger" : "");
        toast.setAttribute("data-auth-toast", "");
        toast.setAttribute("role", "status");
        var main = document.querySelector("main") || document.body;
        main.insertBefore(toast, main.firstChild);
      }
      toast.textContent = message;
    }
  }

  function renderSlot() {
    var slot = document.querySelector("[data-auth-slot]");
    if (!slot) {
      return;
    }

    if (!slot.childElementCount) {
      slot.innerHTML =
        '<button class="auth-signin" type="button" data-auth-signin data-auth-signed-out aria-label="Sign in with Google" disabled>' +
          ICONS.person +
          '<span class="auth-label">Sign in</span>' +
        "</button>" +
        '<div class="auth-account" data-auth-account hidden>' +
          '<button class="auth-toggle" type="button" data-auth-toggle aria-haspopup="menu" aria-expanded="false" aria-label="Open account menu">' +
            '<span class="auth-avatar" data-auth-avatar aria-hidden="true">' + ICONS.person + "</span>" +
          "</button>" +
          '<div class="auth-popover" data-auth-popover role="menu" hidden>' +
            '<div class="auth-identity">' +
              '<span class="auth-name" data-auth-name></span>' +
              '<span class="auth-email" data-auth-email></span>' +
            "</div>" +
            '<a class="auth-menu-link" href="my-uploads.html" role="menuitem">My uploads</a>' +
            '<a class="auth-menu-link" href="admin.html" role="menuitem" data-auth-admin hidden>Admin console</a>' +
            '<button class="auth-menu-link" type="button" data-auth-signout role="menuitem">Sign out</button>' +
          "</div>" +
        "</div>";
    }
  }

  function renderAvatar(user) {
    var box = document.querySelector("[data-auth-avatar]");
    if (!box) {
      return;
    }

    if (user && user.photoURL) {
      var image = document.createElement("img");
      image.src = user.photoURL;
      image.alt = "";
      image.referrerPolicy = "no-referrer";
      box.replaceChildren(image);
      return;
    }

    var label = user && (user.displayName || user.email) ? (user.displayName || user.email).charAt(0).toUpperCase() : "";
    box.textContent = label || "";
    if (!label) {
      box.innerHTML = ICONS.person;
    }
  }

  function render() {
    renderSlot();

    var signedOut = !state.user;
    var displayName = state.user ? state.user.displayName || state.user.email || "Signed in" : "";
    var email = state.user ? state.user.email || "" : "";

    document.querySelectorAll("[data-auth-signed-out]").forEach(function (node) {
      node.hidden = !signedOut;
    });
    document.querySelectorAll("[data-auth-signed-in]").forEach(function (node) {
      node.hidden = signedOut;
    });
    document.querySelectorAll("[data-auth-admin]").forEach(function (node) {
      node.hidden = signedOut || !state.isAdmin;
    });
    document.querySelectorAll("[data-auth-nonadmin]").forEach(function (node) {
      node.hidden = signedOut || state.isAdmin;
    });
    document.querySelectorAll("[data-auth-owner]").forEach(function (node) {
      node.hidden = signedOut || !state.isOwner;
    });
    document.querySelectorAll("[data-auth-admin-only]").forEach(function (node) {
      node.hidden = signedOut || !state.isAdmin || state.isOwner;
    });

    document.querySelectorAll("[data-auth-signin]").forEach(function (button) {
      button.hidden = !signedOut;
      button.disabled = !state.ready || state.busy;
      button.setAttribute("aria-busy", state.busy ? "true" : "false");
    });
    document.querySelectorAll("[data-auth-signout]").forEach(function (button) {
      button.disabled = state.busy;
    });

    setText(document.querySelectorAll("[data-auth-name]"), displayName);
    setText(document.querySelectorAll("[data-auth-email]"), email);
    renderAvatar(state.user);

    var account = document.querySelector("[data-auth-account]");
    if (account) {
      account.hidden = signedOut;
    }
    var toggle = document.querySelector("[data-auth-toggle]");
    if (toggle) {
      toggle.classList.toggle("is-signed-in", !signedOut);
      toggle.setAttribute("aria-label", signedOut ? "Open account menu" : "Open account menu for " + displayName);
    }

    if (signedOut) {
      closeMenu();
    } else {
      setMenu(accountOpen);
    }
  }

  function setMenu(open) {
    accountOpen = open;
    var toggle = document.querySelector("[data-auth-toggle]");
    var popover = document.querySelector("[data-auth-popover]");
    if (toggle) {
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    }
    if (popover) {
      popover.hidden = !open;
    }
  }

  function closeMenu() {
    accountOpen = false;
    setMenu(false);
  }

  function dispatch() {
    document.dispatchEvent(new CustomEvent("keyflaw:auth", {
      detail: {
        user: state.user,
        profile: state.profile,
        isAdmin: state.isAdmin,
        isOwner: state.isOwner,
        ready: state.ready
      }
    }));
  }

  function authMessage(error) {
    var code = error && error.code ? error.code : "";
    if (code === "auth/popup-closed-by-user") {
      return "Sign-in was closed. Try again when ready.";
    }
    if (code === "auth/popup-blocked") {
      return "Your browser blocked the sign-in window. Allow popups for this site and try again.";
    }
    if (code === "auth/unauthorized-domain") {
      return "This domain is not authorized for sign-in yet.";
    }
    if (code === "auth/network-request-failed") {
      return "The network request failed. Check your connection and try again.";
    }
    if (code === "auth/cancelled-popup-request") {
      return "Another sign-in attempt is already open.";
    }
    if (code === "auth/operation-not-allowed") {
      return "Google sign-in is disabled in Firebase Console. Enable Google under Authentication -> Sign-in method.";
    }
    return "Sign-in could not finish. Try again in a moment.";
  }

  function recordLogin(user) {
    db.collection("auditLogs").add({
      actorUid: user.uid,
      actorName: user.displayName || user.email || "Keyflaw user",
      action: "login",
      targetType: "session",
      targetId: user.uid,
      details: "Google sign-in",
      at: firebase.firestore.FieldValue.serverTimestamp()
    }).catch(function () {});
  }

  function signIn() {
    if (!state.ready || state.busy) {
      return;
    }

    state.busy = true;
    setMessage("", false);
    render();

    var provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });

    auth.signInWithPopup(provider).then(function (result) {
      if (result.user) {
        recordLogin(result.user);
      }
    }).catch(function (error) {
      state.busy = false;
      state.ready = true;
      setMessage(authMessage(error), true);
      render();
    });
  }

  function signOut() {
    if (state.busy) {
      return;
    }

    state.busy = true;
    closeMenu();
    render();

    auth.signOut().catch(function () {
      setMessage("Sign-out could not finish. Try again.", true);
      state.busy = false;
      render();
    });
  }

  function profileData(user) {
    return {
      displayName: user.displayName || "Keyflaw user",
      photoURL: user.photoURL || "",
      email: user.email || "",
      lastSeen: firebase.firestore.FieldValue.serverTimestamp()
    };
  }

  function mergeProfile(existing, updates) {
    var base = existing || {};
    return {
      displayName: updates.displayName || base.displayName || "Keyflaw user",
      photoURL: updates.photoURL !== undefined ? updates.photoURL : (base.photoURL || ""),
      email: updates.email !== undefined ? updates.email : (base.email || ""),
      banned: Boolean(base.banned),
      uploadCountToday: typeof base.uploadCountToday === "number" ? base.uploadCountToday : 0,
      lastUploadDay: typeof base.lastUploadDay === "string" ? base.lastUploadDay : ""
    };
  }

  function loadProfile(user) {
    var data = profileData(user);
    var ref = db.collection("users").doc(user.uid);
    var currentDoc = null;

    ref.get().then(function (snapshot) {
      if (!snapshot.exists) {
        currentDoc = {
          displayName: data.displayName,
          photoURL: data.photoURL,
          email: data.email,
          banned: false,
          uploadCountToday: 0,
          lastUploadDay: ""
        };
        return ref.set({
          displayName: data.displayName,
          photoURL: data.photoURL,
          email: data.email,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          lastSeen: firebase.firestore.FieldValue.serverTimestamp(),
          banned: false,
          uploadCountToday: 0,
          lastUploadDay: ""
        });
      }
      currentDoc = snapshot.data();
      return ref.update(data);
    }).then(function () {
      return db.collection("admins").doc(user.uid).get();
    }).then(function (admin) {
      var adminData = admin.exists ? admin.data() || {} : null;
      state.profile = mergeProfile(currentDoc, data);
      state.isAdmin = admin.exists;
      state.isOwner = Boolean(adminData && adminData.role === "owner");
      state.ready = true;
      state.busy = false;
      render();
      dispatch();
    }).catch(function () {
      state.profile = mergeProfile(currentDoc, data);
      state.isAdmin = false;
      state.isOwner = false;
      state.ready = true;
      state.busy = false;
      setMessage("Your account is signed in, but the profile could not sync. Reload to try again.", true);
      render();
      dispatch();
    });
  }

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    if (target.closest("[data-auth-signin]")) {
      event.preventDefault();
      signIn();
      return;
    }

    if (target.closest("[data-auth-signout]")) {
      event.preventDefault();
      signOut();
      return;
    }

    if (target.closest("[data-auth-toggle]")) {
      event.preventDefault();
      setMenu(!accountOpen);
      return;
    }

    if (!target.closest("[data-auth-account]")) {
      closeMenu();
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
      closeMenu();
    }
  });

  auth.onAuthStateChanged(function (user) {
    state.user = user;
    state.busy = false;
    setMessage("", false);

    if (!user) {
      state.profile = null;
      state.isAdmin = false;
      state.isOwner = false;
      state.ready = true;
      render();
      dispatch();
      return;
    }

    loadProfile(user);
  });

  window.KeyflawAuth = {
    current: function () {
      return {
        user: state.user,
        profile: state.profile,
        isAdmin: state.isAdmin,
        isOwner: state.isOwner,
        ready: state.ready
      };
    },
    refreshProfile: function () {
      if (!state.user) {
        return Promise.resolve(null);
      }
      return db.collection("users").doc(state.user.uid).get().then(function (snapshot) {
        if (snapshot.exists) {
          state.profile = mergeProfile(snapshot.data(), state.profile || {});
          dispatch();
        }
        return state.profile;
      });
    },
    signIn: signIn,
    signOut: signOut
  };
})();
