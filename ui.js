(function () {
  "use strict";

  var THEME_KEY = "keyflaw-theme";
  var INSTALL_DISMISS_KEY = "keyflaw-install-dismissed";
  var deferredInstallPrompt = null;

  function isMobileDevice() {
    var ua = navigator.userAgent || "";
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
      return true;
    }
    if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) {
      return true;
    }
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches && window.matchMedia("(max-width: 1024px)").matches) {
      return true;
    }
    return false;
  }

  function isStandaloneMode() {
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) {
      return true;
    }
    return Boolean(window.navigator && window.navigator.standalone);
  }

  window.addEventListener("beforeinstallprompt", function (event) {
    if (!isMobileDevice()) {
      return;
    }
    event.preventDefault();
    deferredInstallPrompt = event;
    if (document.body) {
      showInstallBanner();
    }
  });

  window.addEventListener("appinstalled", function () {
    deferredInstallPrompt = null;
    removeInstallBanner();
  });
  var LINKS = [
    { href: "index.html", label: "App Store", page: "store" },
    { href: "plugins.html", label: "Plugins", page: "plugins" },
    { href: "upload.html", label: "Uploads", page: "upload" },
    { href: "my-uploads.html", label: "My Uploads", page: "uploads" },
    { href: "admin.html", label: "Admin Console", page: "admin", adminOnly: true }
  ];
  var ICONS = {
    logo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4v16"/><path d="M18 4 9 12l9 8"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="M4.93 4.93l1.41 1.41"/><path d="M17.66 17.66l1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="M4.93 19.07l1.41-1.41"/><path d="M17.66 6.34l1.41-1.41"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>',
    menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 6 12 12"/><path d="M18 6 6 18"/></svg>',
    install: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M12 8v6"/><path d="m9.5 11.5 2.5 2.5 2.5-2.5"/></svg>'
  };

  function currentPage() {
    return document.body ? document.body.getAttribute("data-page") || "" : "";
  }

  function navLinks() {
    var page = currentPage();
    var isAdmin = Boolean(window.KeyflawAuth && window.KeyflawAuth.current && window.KeyflawAuth.current().isAdmin);
    return LINKS.map(function (link) {
      var current = link.page === page ? ' aria-current="page"' : "";
      var adminAttr = link.adminOnly ? ' data-auth-admin' + (isAdmin ? "" : " hidden") : "";
      return '<a class="nav-link" href="' + link.href + '"' + current + adminAttr + ">" + link.label + "</a>";
    }).join("");
  }

  function renderNav() {
    var host = document.querySelector("[data-site-nav]");
    if (!host) {
      return null;
    }

    host.classList.add("site-header");
    host.innerHTML =
      '<div class="wrap nav-inner">' +
        '<a class="brand" href="index.html" aria-label="Keyflaw home">' +
          '<span class="brand-mark" aria-hidden="true"><img class="brand-logo" src="icons/logo.png" alt=""></span>' +
          '<span class="brand-text">Keyflaw</span>' +
        "</a>" +
        '<nav class="site-nav" id="siteNav" aria-label="Primary">' + navLinks() + "</nav>" +
        '<div class="nav-actions">' +
          '<div class="auth-slot" data-auth-slot></div>' +
          '<button class="theme-toggle" type="button" data-theme-toggle aria-label="Switch to light theme" aria-pressed="true">' + ICONS.sun + "</button>" +
          '<button class="nav-toggle" type="button" data-nav-toggle aria-controls="siteNav" aria-expanded="false" aria-label="Open menu">' +
            '<span class="icon-menu">' + ICONS.menu + "</span>" +
            '<span class="icon-close">' + ICONS.close + "</span>" +
          "</button>" +
        "</div>" +
      "</div>";

    return host;
  }

  function setThemeColor(theme) {
    var meta = document.getElementById("themeColor");
    if (meta) {
      meta.setAttribute("content", theme === "dark" ? "#07142f" : "#f4f6fb");
    }
  }

  function applyTheme(theme, persist) {
    var isDark = theme === "dark";
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
    setThemeColor(isDark ? "dark" : "light");

    document.querySelectorAll("[data-theme-toggle]").forEach(function (button) {
      button.innerHTML = isDark ? ICONS.sun : ICONS.moon;
      button.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
      button.setAttribute("aria-pressed", isDark ? "true" : "false");
    });

    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, isDark ? "dark" : "light");
      } catch (error) {
        return;
      }
      document.dispatchEvent(new CustomEvent("keyflaw:themechange", { detail: { theme: isDark ? "dark" : "light" } }));
    }
  }

  function toggleTheme() {
    applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark", true);
  }

  function setNav(host, open) {
    if (!host) {
      return;
    }

    host.classList.toggle("nav-open", open);
    var button = host.querySelector("[data-nav-toggle]");
    if (button) {
      button.setAttribute("aria-expanded", open ? "true" : "false");
      button.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    }
  }

  function init() {
    var header = renderNav();
    var stored = null;

    try {
      stored = localStorage.getItem(THEME_KEY);
    } catch (error) {
      stored = null;
    }

    applyTheme(stored === "light" ? "light" : "dark", false);
    setThemeColor(document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");

    document.querySelectorAll("[data-year]").forEach(function (node) {
      node.textContent = String(new Date().getFullYear());
    });

    document.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      if (target.closest("[data-theme-toggle]")) {
        toggleTheme();
        return;
      }

      if (target.closest("[data-nav-toggle]")) {
        setNav(header, !header.classList.contains("nav-open"));
        return;
      }

      if (target.closest(".nav-link")) {
        setNav(header, false);
      }
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        setNav(header, false);
      }
    });

    window.addEventListener("resize", function () {
      if (window.innerWidth >= 768) {
        setNav(header, false);
      }
      if (!isMobileDevice()) {
        removeInstallBanner();
      } else {
        showInstallBanner();
      }
    });

    initPwa();
  }

  function removeInstallBanner() {
    var existing = document.querySelector("[data-install-banner]");
    if (existing) {
      existing.remove();
    }
  }

  function installGuideText() {
    var ua = navigator.userAgent || "";
    if (/iPad|iPhone|iPod/i.test(ua)) {
      return "Tap Share in Safari, then choose Add to Home Screen.";
    }
    return "Open your browser menu and tap Add to Home screen or Install app.";
  }

  function showInstallBanner() {
    if (!isMobileDevice() || !document.body || document.querySelector("[data-install-banner]")) {
      return;
    }
    try {
      if (localStorage.getItem(INSTALL_DISMISS_KEY) === "1") {
        return;
      }
    } catch (error) {}
    if (isStandaloneMode()) {
      return;
    }

    var banner = document.createElement("aside");
    banner.className = "install-banner card";
    banner.setAttribute("data-install-banner", "");
    banner.setAttribute("aria-label", "Install Keyflaw app");
    banner.innerHTML =
      '<div class="install-copy">' +
        '<span class="install-icon" aria-hidden="true">' + ICONS.install + "</span>" +
        '<div><strong>Install Keyflaw</strong><p data-install-note>Add to Home Screen for offline catalog access.</p></div>' +
      "</div>" +
      '<div class="install-actions">' +
        '<button class="btn btn-primary btn-small" type="button" data-install-accept>Install</button>' +
        '<button class="btn btn-ghost btn-small" type="button" data-install-dismiss>Not now</button>' +
      "</div>";

    var acceptBtn = banner.querySelector("[data-install-accept]");
    var dismissBtn = banner.querySelector("[data-install-dismiss]");
    var noteNode = banner.querySelector("[data-install-note]");

    acceptBtn.addEventListener("click", function () {
      if (deferredInstallPrompt) {
        promptInstall();
        return;
      }
      if (noteNode) {
        noteNode.textContent = installGuideText();
      }
      acceptBtn.hidden = true;
      dismissBtn.textContent = "Got it";
    });
    dismissBtn.addEventListener("click", function () {
      try {
        localStorage.setItem(INSTALL_DISMISS_KEY, "1");
      } catch (error) {}
      removeInstallBanner();
    });
    document.body.appendChild(banner);
  }

  function promptInstall() {
    if (!deferredInstallPrompt) {
      return Promise.resolve(null);
    }
    var promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    removeInstallBanner();
    return Promise.resolve(promptEvent.prompt()).then(function () {
      return promptEvent.userChoice || null;
    });
  }

  function initPwa() {
    if ("serviceWorker" in navigator && window.location.protocol !== "file:") {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("./sw.js").catch(function () {});
      });
    }

    if (!isMobileDevice()) {
      return;
    }

    if (deferredInstallPrompt) {
      showInstallBanner();
      return;
    }

    window.setTimeout(function () {
      showInstallBanner();
    }, 900);
  }

  window.KeyflawPWA = {
    canInstall: function () {
      return Boolean(deferredInstallPrompt);
    },
    promptInstall: promptInstall
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
