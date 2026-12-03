(function () {
  "use strict";

  var db = null;
  if (window.FIREBASE_CONFIG && window.firebase) {
    try {
      if (!firebase.apps || !firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
      }
      db = firebase.firestore();
    } catch (error) {
      db = null;
    }
  }
  var CACHE_KEY = "keyflaw-catalog-v1";
  var CACHE_TTL = 5 * 60 * 1000;
  var view = document.body ? document.body.getAttribute("data-view") || "catalog" : "catalog";
  var state = {
    plugins: [],
    apps: [],
    loaded: false,
    filters: {
      type: "all",
      tag: "",
      query: "",
      sort: "newest"
    }
  };

  var ICONS = {
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.6 5.3 5.9 0.9-4.3 4.2 1 5.9-5.2-2.7-5.2 2.7 1-5.9-4.3-4.2 5.9-0.9Z"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.5 6.8-4"/><path d="m8.6 13.5 6.8 4"/></svg>',
    plugin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>',
    app: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2.8 20h18.4Z"/><path d="M12 9v5"/><path d="M12 17h.01"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>',
    sparkle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/></svg>'
  };

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) {
      element.className = className;
    }
    if (text !== undefined && text !== null) {
      element.textContent = text;
    }
    return element;
  }

  function icon(name, className) {
    var span = node("span", className || "inline-icon");
    span.innerHTML = ICONS[name] || "";
    return span;
  }

  function clear(element) {
    if (element) {
      element.replaceChildren();
    }
  }

  function asArray(value) {
    if (Array.isArray(value)) {
      return value.slice();
    }
    if (value && typeof value === "object") {
      return Object.keys(value).map(function (key) {
        var item = value[key];
        if (item && typeof item === "object" && !item.id) {
          item.id = key;
        }
        return item;
      });
    }
    return [];
  }

  function asNumber(value) {
    var number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function asString(value) {
    return value === undefined || value === null ? "" : String(value);
  }

  function safeUrl(value) {
    if (!value) {
      return "";
    }
    try {
      var url = new URL(String(value), window.location.href);
      if (url.protocol === "http:" || url.protocol === "https:") {
        return url.href;
      }
    } catch (error) {}
    return "";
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

  function formatNumber(value) {
    try {
      return new Intl.NumberFormat().format(asNumber(value));
    } catch (error) {
      return String(asNumber(value));
    }
  }

  function shortText(value, limit) {
    var text = asString(value).trim();
    if (!text || text.length <= limit) {
      return text;
    }
    return text.slice(0, limit - 1).trimEnd() + "...";
  }

  function typeName(type) {
    return type === "kfplug" ? "kfplug" : "kfpack";
  }

  function effectNames(value) {
    return asArray(value).map(function (effect) {
      if (typeof effect === "string") {
        return effect;
      }
      return asString(effect && (effect.name || effect.id || effect.title));
    }).filter(Boolean);
  }

  function tagNames(value) {
    return asArray(value).map(function (tag) {
      return typeof tag === "string" ? tag : asString(tag && (tag.name || tag.id));
    }).filter(Boolean);
  }

  function normalizeVersion(value) {
    var item = value || {};
    return {
      version: asString(item.version) || "1.0.0",
      versionCode: asNumber(item.versionCode),
      changelog: asString(item.changelog),
      fileRepoPath: asString(item.fileRepoPath),
      releaseAssetURL: asString(item.releaseAssetURL),
      size: asNumber(item.size),
      releaseDate: item.releaseDate || item.submittedAt || null,
      status: asString(item.status) || "approved"
    };
  }

  function normalizePlugin(value) {
    var plugin = value || {};
    var id = asString(plugin.id || plugin.pluginId);
    if (!id) {
      return null;
    }
    return {
      id: id,
      type: typeName(plugin.type),
      name: asString(plugin.name) || "Untitled plugin",
      author: asString(plugin.author || plugin.uploaderName) || "Unknown creator",
      description: asString(plugin.description),
      tags: tagNames(plugin.tags),
      screenshotURL: asString(plugin.screenshotURL),
      version: asString(plugin.version) || "1.0.0",
      versionCode: asNumber(plugin.versionCode),
      effects: effectNames(plugin.effects),
      paramsPreview: asString(plugin.paramsPreview),
      status: asString(plugin.status) || "approved",
      uploaderUid: asString(plugin.uploaderUid),
      fileRepoPath: asString(plugin.fileRepoPath),
      fileSize: asNumber(plugin.fileSize),
      downloadCount: asNumber(plugin.downloadCount),
      featured: Boolean(plugin.featured),
      featuredOrder: typeof plugin.featured === "number" ? plugin.featured : asNumber(plugin.featuredOrder),
      ratingAvg: asNumber(plugin.ratingAvg),
      ratingCount: asNumber(plugin.ratingCount),
      submittedAt: plugin.submittedAt || null,
      reviewedAt: plugin.reviewedAt || null
    };
  }

  function normalizeApp(value) {
    var item = value || {};
    var id = asString(item.id || item.appId);
    if (!id) {
      return null;
    }
    var versions = asArray(item.versions).map(normalizeVersion).sort(compareVersions);
    return {
      id: id,
      name: asString(item.name) || "Untitled app",
      iconURL: asString(item.iconURL),
      description: asString(item.description),
      featured: Boolean(item.featured),
      featuredOrder: typeof item.featured === "number" ? item.featured : asNumber(item.featuredOrder),
      downloadCount: asNumber(item.downloadCount),
      versions: versions
    };
  }

  function compareVersions(a, b) {
    if (b.versionCode !== a.versionCode) {
      return b.versionCode - a.versionCode;
    }
    var aDate = toDate(a.releaseDate);
    var bDate = toDate(b.releaseDate);
    return (bDate ? bDate.getTime() : 0) - (aDate ? aDate.getTime() : 0);
  }

  function applyCatalog(data) {
    var source = data || {};
    state.plugins = asArray(source.plugins).map(normalizePlugin).filter(Boolean);
    state.apps = asArray(source.apps).map(normalizeApp).filter(Boolean);
    state.loaded = true;
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) {
        return null;
      }
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.at || !parsed.data) {
        return null;
      }
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function writeCache(data) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data: data }));
    } catch (error) {}
  }

  function configureDownloadLink(anchor, url) {
    anchor.href = url;
    var isSameOrigin = false;
    try {
      isSameOrigin = new URL(url, window.location.href).origin === window.location.origin;
    } catch (error) {
      isSameOrigin = false;
    }
    if (isSameOrigin) {
      anchor.setAttribute("download", "");
    } else {
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
    }
  }

  function isReloadNavigation() {
    try {
      if (window.performance && typeof window.performance.getEntriesByType === "function") {
        var entries = window.performance.getEntriesByType("navigation");
        if (entries && entries[0] && entries[0].type === "reload") {
          return true;
        }
      }
      if (window.performance && window.performance.navigation && window.performance.navigation.type === 1) {
        return true;
      }
    } catch (error) {}
    return false;
  }

  function renderLoadingSkeletons() {
    if (view === "catalog") {
      renderSkeletonGrid("[data-plugin-grid]", 3, "[data-catalog-empty]");
    } else if (view === "apps") {
      renderSkeletonGrid("[data-app-grid]", 2, "[data-apps-empty]");
    }
  }

  function renderSkeletonGrid(gridSelector, count, emptySelector) {
    var grid = document.querySelector(gridSelector);
    if (!grid) {
      return;
    }
    clear(grid);
    for (var i = 0; i < count; i += 1) {
      var card = node("div", "card skeleton-card");
      card.setAttribute("aria-hidden", "true");
      card.appendChild(node("div", "skeleton skeleton-avatar"));
      card.appendChild(node("div", "skeleton skeleton-title"));
      card.appendChild(node("div", "skeleton skeleton-text"));
      card.appendChild(node("div", "skeleton skeleton-text skeleton-short"));
      grid.appendChild(card);
    }
    var empty = document.querySelector(emptySelector);
    if (empty) {
      empty.hidden = true;
    }
  }

  function loadCatalog() {
    var cached = readCache();
    var reloading = isReloadNavigation();
    if (cached) {
      applyCatalog(cached.data);
      if (view === "catalog") {
        renderCatalog();
        renderFeatured("plugin");
      } else if (view === "apps") {
        renderApps();
      }
      if (!reloading && Date.now() - cached.at < CACHE_TTL) {
        return Promise.resolve();
      }
    } else {
      renderLoadingSkeletons();
    }
    if (!db) {
      if (!cached) {
        showCatalogError();
        showAppsError();
      }
      return Promise.resolve();
    }

    return db.collection("catalog").doc("main").get().then(function (snapshot) {
      var data = snapshot.exists ? snapshot.data() : { plugins: [], apps: [] };
      applyCatalog(data);
      writeCache(data);
      if (view === "catalog") {
        renderCatalog();
        renderFeatured("plugin");
      } else if (view === "apps") {
        renderApps();
      }
    }).catch(function () {
      if (!cached) {
        showCatalogError();
        showAppsError();
      }
    });
  }

  function pluginFileUrl(plugin) {
    if (plugin.fileRepoPath) {
      return safeUrl(plugin.fileRepoPath);
    }
    if (plugin.type && plugin.version) {
      return safeUrl("files/" + plugin.type + "/" + encodeURIComponent(plugin.id) + "-" + encodeURIComponent(plugin.version) + "." + plugin.type);
    }
    return "";
  }

  function hashSeed(text) {
    var h = 2166136261;
    var s = String(text || "keyflaw");
    for (var i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  }

  function classifyEffect(plugin) {
    var blob = [
      plugin && plugin.name,
      plugin && plugin.description,
      plugin && plugin.id
    ].concat(
      plugin && Array.isArray(plugin.effects) ? plugin.effects : [],
      plugin && Array.isArray(plugin.tags) ? plugin.tags : []
    ).join(" ").toLowerCase();

    if (/glass|frost|liquid|bokeh|blur/.test(blob)) {
      return { kind: "glass", badge: "GLASS & BLUR", bg: "#09173b", primary: "#60a5fa", accent: "#bae6fd", secondary: "#38bdf8" };
    }
    if (/warp|bulge|pinch|ripple|fisheye|shockwave|turbulence|distort/.test(blob)) {
      return { kind: "warp", badge: "WARP & LENS", bg: "#0a1336", primary: "#3b82f6", accent: "#38bdf8", secondary: "#a855f7" };
    }
    if (/cc_|color|mbl|hls|levels|tritone|twostrip|bloom|chroma|azure|aether|contrast|tone/.test(blob)) {
      return { kind: "color", badge: "COLOR GRADING", bg: "#10122b", primary: "#f43f5e", accent: "#fbbf24", secondary: "#38bdf8" };
    }
    if (/shake|motion|oscillate|swing|flip|scale|repeat/.test(blob)) {
      return { kind: "motion", badge: "MOTION & SHAKE", bg: "#081533", primary: "#2563eb", accent: "#34d399", secondary: "#60a5fa" };
    }
    if (/pixel|sort|glitch|raster|scan|3d|convolution|tracery|obsidian/.test(blob)) {
      return { kind: "glitch", badge: "VFX & SHADERS", bg: "#090d1a", primary: "#ec4899", accent: "#38bdf8", secondary: "#818cf8" };
    }
    return { kind: "default", badge: "SHADER PACK", bg: "#0a173d", primary: "#1836b8", accent: "#60a5fa", secondary: "#93c5fd" };
  }

  function createEffectPreview(plugin, compact) {
    var canvas = node("canvas", "effect-preview-canvas");
    var w = compact ? 256 : 640;
    var h = compact ? 256 : 360;
    canvas.width = w;
    canvas.height = h;
    canvas.setAttribute("aria-label", (plugin && plugin.name ? plugin.name : "Plugin") + " effect preview");
    var ctx = canvas.getContext && canvas.getContext("2d");
    if (!ctx) {
      return null;
    }

    var info = classifyEffect(plugin || {});
    var seed = hashSeed(plugin && (plugin.id || plugin.name));
    var cx = w / 2 + ((seed % 7) - 3) * (compact ? 5 : 14);
    var cy = (compact ? h / 2 : 165) + (((seed >> 4) % 5) - 2) * (compact ? 4 : 8);
    var sxRatio = w / 640;
    var syRatio = h / 360;

    ctx.fillStyle = info.bg;
    ctx.fillRect(0, 0, w, h);

    if (compact) {
      ctx.save();
      ctx.scale(w / 360, h / 360);
      cx = 180;
      cy = 180;
      w = 360;
      h = 360;
    }

    // Subtle background dot grid
    ctx.fillStyle = "rgba(148, 163, 184, 0.14)";
    for (var gx = 32; gx < w; gx += 32) {
      for (var gy = 28; gy < (compact ? h : h - 40); gy += 32) {
        ctx.fillRect(gx, gy, 2, 2);
      }
    }

    ctx.save();
    if (info.kind === "warp") {
      // Polar-distorted concentric grid & shockwave rings
      ctx.strokeStyle = info.primary;
      ctx.lineWidth = 2;
      for (var r = 34; r <= 186; r += 26) {
        ctx.globalAlpha = Math.max(0.2, 0.85 - r / 230);
        ctx.beginPath();
        for (var a = 0; a <= 64; a += 1) {
          var th = (a / 64) * Math.PI * 2;
          var wobble = Math.sin(th * 6 + r * 0.08 + (seed % 5)) * 7;
          var rr = r + wobble;
          var px = cx + Math.cos(th) * rr * 1.15;
          var py = cy + Math.sin(th) * rr * 0.82;
          if (a === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
      }
      ctx.globalAlpha = 0.7;
      ctx.strokeStyle = info.accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(cx - 4, cy, 88, 62, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = info.secondary;
      ctx.beginPath();
      ctx.ellipse(cx + 5, cy + 2, 88, 62, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (info.kind === "glass") {
      // Layered translucent frosted panes + bokeh specular circles
      var circles = [
        [150, 120, 56, info.primary],
        [470, 110, 72, info.secondary],
        [330, 210, 88, info.accent]
      ];
      circles.forEach(function (c) {
        ctx.globalAlpha = 0.24;
        ctx.fillStyle = c[3];
        ctx.beginPath();
        ctx.arc(c[0], c[1], c[2], 0, Math.PI * 2);
        ctx.fill();
      });
      var panes = [
        { x: cx - 150, y: 58, pw: 210, ph: 150, rot: -0.09, alpha: 0.16 },
        { x: cx - 35, y: 82, pw: 225, ph: 156, rot: 0.07, alpha: 0.22 }
      ];
      panes.forEach(function (p) {
        ctx.save();
        ctx.translate(p.x + p.pw / 2, p.y + p.ph / 2);
        ctx.rotate(p.rot);
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(-p.pw / 2, -p.ph / 2, p.pw, p.ph);
        ctx.globalAlpha = 0.65;
        ctx.strokeStyle = info.accent;
        ctx.lineWidth = 2;
        ctx.strokeRect(-p.pw / 2, -p.ph / 2, p.pw, p.ph);
        ctx.restore();
      });
    } else if (info.kind === "color") {
      // LUT S-curve scope + RGB waveform bars
      var sx = 120;
      var sy = 42;
      var sw = 400;
      var sh = 210;
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(sx, sy, sw, sh);
      ctx.globalAlpha = 0.35;
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 1;
      ctx.strokeRect(sx, sy, sw, sh);
      var channels = [
        [info.primary, -18, 12],
        [info.accent, 0, 0],
        [info.secondary, 16, -14]
      ];
      channels.forEach(function (ch) {
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = ch[0];
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx + 16, sy + sh - 18);
        ctx.bezierCurveTo(sx + 130, sy + sh - 18 + ch[1], sx + 260, sy + 24 + ch[2], sx + sw - 16, sy + 20);
        ctx.stroke();
      });
      var swatches = [info.primary, info.accent, info.secondary, "#6366f1", "#10b981"];
      swatches.forEach(function (col, idx) {
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = col;
        ctx.fillRect(sx + 18 + idx * 76, sy + sh - 10, 62, 6);
      });
    } else if (info.kind === "motion") {
      // Motion trail frames & velocity arcs
      ctx.lineWidth = 2.5;
      for (var t = 0; t < 4; t += 1) {
        ctx.save();
        ctx.translate(cx + (t - 1.5) * 28, cy + Math.sin(t + seed) * 14);
        ctx.rotate((t - 1.5) * 0.08);
        ctx.globalAlpha = 0.24 + t * 0.2;
        ctx.strokeStyle = t % 2 === 0 ? info.primary : info.accent;
        ctx.strokeRect(-72, -48, 144, 96);
        ctx.restore();
      }
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = info.accent;
      ctx.beginPath();
      ctx.moveTo(90, cy + 50);
      ctx.quadraticCurveTo(cx, cy - 90, w - 90, cy + 30);
      ctx.stroke();
    } else if (info.kind === "glitch") {
      // Pixel sorter slices + chromatic frame
      for (var b = 0; b < 18; b += 1) {
        var bx = 76 + b * 28;
        var bh = 40 + ((seed + b * 37) % 130);
        var by = cy - bh / 2 + (((seed >> (b % 6)) % 5) - 2) * 10;
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = b % 3 === 0 ? info.primary : (b % 3 === 1 ? info.accent : info.secondary);
        ctx.fillRect(bx, by, 14, bh);
      }
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = "#ffffff";
      for (var sl = 60; sl < h - 90; sl += 28) {
        ctx.fillRect(64, sl, w - 128, 2);
      }
    } else {
      // Default geometric studio wave lines + diamond crest
      ctx.lineWidth = 2;
      for (var k = 0; k < 5; k += 1) {
        ctx.globalAlpha = 0.28 + k * 0.12;
        ctx.strokeStyle = k % 2 === 0 ? info.primary : info.accent;
        ctx.beginPath();
        ctx.moveTo(40, 210 - k * 24);
        ctx.bezierCurveTo(210, 90 + k * 14, 420, 260 - k * 16, w - 40, 120 + k * 12);
        ctx.stroke();
      }
    }
    ctx.restore();

    if (compact) {
      ctx.restore();
      return canvas;
    }

    // Bottom info strip showing effect category & actual effect names
    ctx.fillStyle = "rgba(7, 14, 38, 0.84)";
    ctx.fillRect(0, h - 78, w, 78);

    ctx.fillStyle = info.primary;
    ctx.fillRect(20, h - 62, 4, 44);

    ctx.fillStyle = info.accent;
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(info.badge, 34, h - 46);

    var effectSummary = "";
    if (plugin && Array.isArray(plugin.effects) && plugin.effects.length) {
      effectSummary = plugin.effects.slice(0, 2).join("  |  ") + (plugin.effects.length > 2 ? "  +" + (plugin.effects.length - 2) + " more" : "");
    } else if (plugin && plugin.name) {
      effectSummary = plugin.name;
    } else {
      effectSummary = "Keyflaw Effect Package";
    }
    if (effectSummary.length > 52) {
      effectSummary = effectSummary.slice(0, 49) + "...";
    }

    ctx.fillStyle = "#f2f5ff";
    ctx.font = "700 17px system-ui, sans-serif";
    ctx.fillText(effectSummary, 34, h - 22);

    return canvas;
  }

  function media(url, alt, className, plugin, compact) {
    var box = node("div", className || "plugin-shot");
    var imageURL = safeUrl(url);
    if (imageURL) {
      var image = node("img");
      image.src = imageURL;
      image.alt = alt || "";
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      box.appendChild(image);
    } else if (plugin) {
      var previewCanvas = createEffectPreview(plugin, compact);
      if (previewCanvas) {
        box.appendChild(previewCanvas);
      } else {
        box.classList.add("is-fallback");
        box.appendChild(icon("plugin"));
      }
    } else {
      box.classList.add("is-fallback");
      box.appendChild(icon("plugin"));
    }
    return box;
  }

  function chip(text, extra) {
    var element = node("span", "chip" + (extra ? " " + extra : ""), text);
    return element;
  }

  function ratingNode(plugin) {
    var wrap = node("span", "stat");
    wrap.appendChild(icon("star", "stat-icon"));
    var count = asNumber(plugin.ratingCount);
    var text = count > 0 && plugin.ratingAvg > 0 ? plugin.ratingAvg.toFixed(1) + " (" + formatNumber(count) + ")" : "No ratings";
    wrap.appendChild(node("span", null, text));
    return wrap;
  }

  function downloadNode(plugin, className) {
    var url = pluginFileUrl(plugin);
    var link = node("a", "btn btn-primary btn-small" + (className ? " " + className : ""));
    link.appendChild(icon("download"));
    link.appendChild(node("span", null, "Download"));
    if (!url) {
      link.href = "#";
      link.setAttribute("aria-disabled", "true");
      link.classList.add("is-disabled");
      link.addEventListener("click", function (event) {
        event.preventDefault();
      });
      return link;
    }
    configureDownloadLink(link, url);
    link.setAttribute("data-download-plugin", plugin.id);
    return link;
  }

  function makePlayMetaPill(text, withStar) {
    var pill = node("span", "play-meta-pill");
    pill.appendChild(node("span", null, text));
    if (withStar) {
      pill.appendChild(icon("star", "play-meta-star"));
    }
    return pill;
  }

  function bindCardNavigation(card, href) {
    card.addEventListener("click", function (event) {
      var t = event.target;
      if (t && typeof t.closest === "function" && t.closest("a, button")) {
        return;
      }
      window.location.href = href;
    });
  }

  function pluginCard(plugin) {
    var card = node("article", "plugin-card card play-row-card");
    var detailUrl = "plugin.html?id=" + encodeURIComponent(plugin.id);
    card.appendChild(media(plugin.screenshotURL, plugin.name + " preview", "plugin-shot play-list-thumb", plugin, true));

    var body = node("div", "play-list-body");
    var title = node("h3", "play-list-title");
    var titleLink = node("a", null, plugin.name);
    titleLink.href = detailUrl;
    title.appendChild(titleLink);
    body.appendChild(title);

    var descText = plugin.description
      ? shortText(plugin.description, 120)
      : ("by " + (plugin.author || "Keyflaw") + (plugin.effects.length ? " - " + plugin.effects.slice(0, 3).join(", ") : ""));
    body.appendChild(node("p", "play-list-desc", descText));

    var bottom = node("div", "play-list-foot");
    var meta = node("div", "play-list-meta");
    var ratingLabel = plugin.ratingCount > 0 && plugin.ratingAvg > 0 ? plugin.ratingAvg.toFixed(1) : "New";
    meta.appendChild(makePlayMetaPill(ratingLabel, true));
    meta.appendChild(makePlayMetaPill("." + plugin.type + " v" + plugin.version));
    var dlSpan = node("span", "play-meta-text");
    var dlNum = node("span", null, formatNumber(plugin.downloadCount));
    dlNum.setAttribute("data-downloads-for", plugin.id);
    dlSpan.appendChild(dlNum);
    dlSpan.appendChild(node("span", null, " DL"));
    meta.appendChild(dlSpan);
    bottom.appendChild(meta);

    var dlBtn = downloadNode(plugin, "play-row-cta");
    bottom.appendChild(dlBtn);
    body.appendChild(bottom);

    card.appendChild(body);
    bindCardNavigation(card, detailUrl);
    return card;
  }

  function featuredCard(item, kind) {
    var isApp = kind === "app";
    var card = node("a", "featured-card");
    card.href = (isApp ? "app.html?id=" : "plugin.html?id=") + encodeURIComponent(item.id);
    card.appendChild(chip(isApp ? "app" : item.type, "chip-small"));
    card.appendChild(node("strong", null, item.name));
    card.appendChild(node("span", "featured-author", isApp ? "Official release" : "by " + item.author));
    var meta = node("span", "featured-meta");
    if (isApp) {
      meta.appendChild(icon("download", "stat-icon"));
      meta.appendChild(node("span", null, formatNumber(item.downloadCount)));
    } else {
      meta.appendChild(icon("star", "stat-icon"));
      meta.appendChild(node("span", null, item.ratingCount > 0 ? item.ratingAvg.toFixed(1) : "New"));
    }
    card.appendChild(meta);
    return card;
  }

  function renderFeatured(kindFilter) {
    var host = document.querySelector("[data-featured]");
    var track = document.querySelector("[data-featured-track]");
    if (!host || !track) {
      return;
    }
    clear(track);
    var items = [];
    if (!kindFilter || kindFilter === "plugin") {
      state.plugins.forEach(function (plugin) {
        if (plugin.featured) {
          items.push({ kind: "plugin", item: plugin });
        }
      });
    }
    if (!kindFilter || kindFilter === "app") {
      state.apps.forEach(function (appItem) {
        if (appItem.featured) {
          items.push({ kind: "app", item: appItem });
        }
      });
    }
    items.sort(function (a, b) {
      var aOrder = a.item.featuredOrder || 9999;
      var bOrder = b.item.featuredOrder || 9999;
      return aOrder - bOrder || a.item.name.localeCompare(b.item.name);
    });
    var featured = items.slice(0, 6);
    host.hidden = featured.length === 0;
    featured.forEach(function (entry) {
      track.appendChild(featuredCard(entry.item, entry.kind));
    });
  }

  function matches(plugin) {
    if (state.filters.type !== "all" && plugin.type !== state.filters.type) {
      return false;
    }
    var query = state.filters.query.trim().toLowerCase();
    if (!query) {
      return true;
    }
    var haystack = [plugin.name, plugin.author, plugin.description].concat(plugin.tags, plugin.effects).join(" ").toLowerCase();
    return haystack.indexOf(query) !== -1;
  }

  function sortedPlugins(plugins) {
    return plugins.slice().sort(function (a, b) {
      if (state.filters.sort === "downloads") {
        return b.downloadCount - a.downloadCount || a.name.localeCompare(b.name);
      }
      if (state.filters.sort === "rating") {
        return b.ratingAvg - a.ratingAvg || b.ratingCount - a.ratingCount || a.name.localeCompare(b.name);
      }
      if (state.filters.sort === "name") {
        return a.name.localeCompare(b.name);
      }
      var aDate = toDate(a.submittedAt || a.reviewedAt);
      var bDate = toDate(b.submittedAt || b.reviewedAt);
      return (bDate ? bDate.getTime() : 0) - (aDate ? aDate.getTime() : 0);
    });
  }

  function renderCatalog() {
    var grid = document.querySelector("[data-plugin-grid]");
    var empty = document.querySelector("[data-catalog-empty]");
    var count = document.querySelector("[data-catalog-count]");
    if (!grid) {
      return;
    }

    var plugins = sortedPlugins(state.plugins.filter(matches));
    clear(grid);
    plugins.forEach(function (plugin, index) {
      var card = pluginCard(plugin);
      card.style.animation = "kf-fade-up var(--dur-entrance) var(--ease-entrance) " + (Math.min(index, 8) * 0.05) + "s both";
      grid.appendChild(card);
    });

    if (count) {
      count.textContent = plugins.length + (plugins.length === 1 ? " plugin" : " plugins");
    }

    if (empty) {
      empty.hidden = plugins.length > 0 || !state.loaded;
      var title = empty.querySelector("[data-empty-title]");
      var copy = empty.querySelector("[data-empty-copy]");
      var stateChip = empty.querySelector("[data-empty-chip]");
      if (plugins.length === 0 && state.loaded) {
        if (state.plugins.length === 0) {
          title.textContent = "The catalog is warming up";
          copy.textContent = "Approved .kfpack and .kfplug packages will appear here as soon as they are published.";
          stateChip.textContent = "No approved plugins yet";
        } else {
          title.textContent = "No plugins match";
          copy.textContent = "Try a different search, format, or tag. Clear the filters to see the full catalog.";
          stateChip.textContent = "No results";
        }
      }
    }
  }

  function showCatalogError() {
    showEmptyState("[data-catalog-empty]", "Catalog is unavailable", "The store could not reach the catalog right now. Check your connection and try again.", "Offline");
    var grid = document.querySelector("[data-plugin-grid]");
    if (grid) {
      clear(grid);
    }
  }

  function showAppsError() {
    showEmptyState("[data-apps-empty]", "Apps are unavailable", "The app list could not load right now. Check your connection and try again.", "Offline");
    var grid = document.querySelector("[data-app-grid]");
    if (grid) {
      clear(grid);
    }
  }

  function showEmptyState(selector, title, copy, chipText) {
    var empty = document.querySelector(selector);
    if (!empty) {
      return;
    }
    empty.hidden = false;
    var titleNode = empty.querySelector("[data-empty-title]");
    var copyNode = empty.querySelector("[data-empty-copy]");
    var chipNode = empty.querySelector("[data-empty-chip]");
    if (titleNode) {
      titleNode.textContent = title;
    }
    if (copyNode) {
      copyNode.textContent = copy;
    }
    if (chipNode) {
      chipNode.textContent = chipText;
    }
  }

  function initCatalogControls() {
    var tabs = document.querySelector("[data-filter-tabs]");
    var search = document.querySelector("[data-catalog-search]");
    var sort = document.querySelector("[data-catalog-sort]");

    if (tabs) {
      tabs.addEventListener("click", function (event) {
        var button = event.target.closest("[data-filter-type]");
        if (!button) {
          return;
        }
        state.filters.type = button.getAttribute("data-filter-type");
        tabs.querySelectorAll("[data-filter-type]").forEach(function (item) {
          var active = item === button;
          item.classList.toggle("is-active", active);
          item.setAttribute("aria-selected", active ? "true" : "false");
        });
        renderCatalog();
      });
    }

    if (search) {
      search.addEventListener("input", function () {
        state.filters.query = search.value;
        renderCatalog();
      });
    }

    if (sort) {
      sort.addEventListener("change", function () {
        state.filters.sort = sort.value;
        renderCatalog();
      });
    }
  }

  function renderAppVersions(host, versions, appId) {
    clear(host);
    if (!versions.length) {
      host.appendChild(node("p", "hint", "No published versions yet."));
      return;
    }
    versions.forEach(function (version) {
      var row = node("div", "version-row");
      var head = node("div", "version-head");
      head.appendChild(node("strong", null, "v" + version.version));
      if (version.releaseDate) {
        head.appendChild(node("span", "hint", formatDate(version.releaseDate)));
      }
      row.appendChild(head);
      if (version.changelog) {
        row.appendChild(node("p", "version-notes", version.changelog));
      }
      var action = node("a", "btn btn-primary btn-small");
      action.appendChild(icon("download"));
      action.appendChild(node("span", null, "Download APK"));
      var url = safeUrl(version.releaseAssetURL);
      if (!url) {
        action.href = "#";
        action.setAttribute("aria-disabled", "true");
        action.classList.add("is-disabled");
        action.addEventListener("click", function (event) {
          event.preventDefault();
        });
      } else {
        configureDownloadLink(action, url);
        action.setAttribute("data-download-app", appId);
      }
      row.appendChild(action);
      host.appendChild(row);
    });
  }

  function formatSize(bytes) {
    var n = asNumber(bytes);
    if (!n) {
      return "Android APK";
    }
    if (n >= 1048576) {
      return (n / 1048576).toFixed(1) + " MB";
    }
    return Math.max(1, Math.round(n / 1024)) + " KB";
  }

  function appCard(appItem) {
    var detailUrl = "app.html?id=" + encodeURIComponent(appItem.id);
    var card = node("article", "app-card card play-row-card" + (appItem.featured ? " is-featured" : ""));
    var iconBox = node("div", "app-icon play-list-thumb");
    var iconURL = safeUrl(appItem.iconURL);
    if (iconURL) {
      var image = node("img");
      image.src = iconURL;
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      iconBox.appendChild(image);
    } else {
      iconBox.appendChild(icon("app"));
    }
    card.appendChild(iconBox);

    var versions = appItem.versions.slice();
    var latest = versions[0] || null;

    var body = node("div", "play-list-body");
    var titleRow = node("div", "play-list-title-row");
    var title = node("h3", "play-list-title");
    var titleLink = node("a", null, appItem.name);
    titleLink.href = detailUrl;
    title.appendChild(titleLink);
    titleRow.appendChild(title);
    if (appItem.featured) {
      var featuredBadge = node("span", "featured-app-badge");
      featuredBadge.appendChild(icon("sparkle"));
      featuredBadge.appendChild(node("span", null, "Featured"));
      titleRow.appendChild(featuredBadge);
    }
    body.appendChild(titleRow);

    var descText = appItem.description ? shortText(appItem.description, 120) : "Keyflaw Official Android build";
    body.appendChild(node("p", "play-list-desc", descText));

    var bottom = node("div", "play-list-foot");
    var meta = node("div", "play-list-meta");
    meta.appendChild(makePlayMetaPill("Official"));
    meta.appendChild(makePlayMetaPill(latest ? "v" + latest.version : "APK"));
    if (latest && latest.size) {
      meta.appendChild(node("span", "play-meta-text", formatSize(latest.size)));
    } else {
      var dlSpan = node("span", "play-meta-text");
      var dlCount = node("span", null, formatNumber(appItem.downloadCount));
      dlCount.setAttribute("data-downloads-for", appItem.id);
      dlSpan.appendChild(dlCount);
      dlSpan.appendChild(node("span", null, " DL"));
      meta.appendChild(dlSpan);
    }
    bottom.appendChild(meta);

    var installBtn = node("a", "btn btn-primary btn-small play-row-cta play-install-btn");
    installBtn.appendChild(icon("download"));
    installBtn.appendChild(node("span", null, latest ? "Install" : "Soon"));
    var latestUrl = latest ? safeUrl(latest.releaseAssetURL) : "";
    if (!latestUrl) {
      installBtn.href = "#";
      installBtn.setAttribute("aria-disabled", "true");
      installBtn.classList.add("is-disabled");
      installBtn.addEventListener("click", function (event) {
        event.preventDefault();
      });
    } else {
      configureDownloadLink(installBtn, latestUrl);
      installBtn.setAttribute("data-download-app", appItem.id);
    }
    bottom.appendChild(installBtn);
    body.appendChild(bottom);

    card.appendChild(body);
    bindCardNavigation(card, detailUrl);
    return card;
  }

  function sortedApps(apps) {
    return apps.slice().sort(function (a, b) {
      if (a.featured !== b.featured) {
        return a.featured ? -1 : 1;
      }
      if (a.featured && b.featured) {
        var aOrder = a.featuredOrder || 9999;
        var bOrder = b.featuredOrder || 9999;
        if (aOrder !== bOrder) {
          return aOrder - bOrder;
        }
        return a.name.localeCompare(b.name);
      }
      return 0;
    });
  }

  function renderApps() {
    var grid = document.querySelector("[data-app-grid]");
    var empty = document.querySelector("[data-apps-empty]");
    if (!grid) {
      return;
    }
    clear(grid);
    sortedApps(state.apps).forEach(function (appItem, index) {
      var card = appCard(appItem);
      card.style.animation = "kf-fade-up var(--dur-entrance) var(--ease-entrance) " + (Math.min(index, 8) * 0.05) + "s both";
      grid.appendChild(card);
    });
    if (empty) {
      empty.hidden = state.apps.length > 0 || !state.loaded;
      if (state.apps.length === 0 && state.loaded) {
        var title = empty.querySelector("[data-empty-title]");
        var copy = empty.querySelector("[data-empty-copy]");
        var chipNode = empty.querySelector("[data-empty-chip]");
        title.textContent = "No app releases yet";
        copy.textContent = "Official Keyflaw builds will appear here with version notes and direct APK links.";
        chipNode.textContent = "Release publishing is being prepared";
      }
    }
  }

  function loadAppVersions(appId) {
    if (!db) {
      return Promise.resolve([]);
    }
    var base = db.collection("apps").doc(appId).collection("versions");
    return base.orderBy("releaseDate", "desc").get().then(function (snapshot) {
      return snapshot.docs.map(function (item) {
        return normalizeVersion(Object.assign({ id: item.id }, item.data()));
      }).sort(compareVersions);
    }).catch(function () {
      return base.get().then(function (snapshot) {
        return snapshot.docs.map(function (item) {
          return normalizeVersion(Object.assign({ id: item.id }, item.data()));
        }).sort(compareVersions);
      });
    });
  }

  function shouldCount(kind, id) {
    var key = "keyflaw-download-" + kind + "-" + id;
    var day = new Date().toISOString().slice(0, 10);
    try {
      if (localStorage.getItem(key) === day) {
        return false;
      }
      localStorage.setItem(key, day);
      return true;
    } catch (error) {
      return true;
    }
  }

  function bumpCount(kind, id) {
    if (!shouldCount(kind, id)) {
      return;
    }
    var collection = kind === "app" ? "apps" : "plugins";
    if (db) {
      db.collection(collection).doc(id).update({
        downloadCount: firebase.firestore.FieldValue.increment(1)
      }).catch(function () {});
    }
    var list = kind === "app" ? state.apps : state.plugins;
    list.forEach(function (item) {
      if (item.id === id) {
        item.downloadCount += 1;
      }
    });
    document.querySelectorAll("[data-downloads-for]").forEach(function (element) {
      if (element.getAttribute("data-downloads-for") === id) {
        var current = parseInt(element.textContent.replace(/[^0-9]/g, ""), 10) || 0;
        element.textContent = formatNumber(current + 1);
      }
    });
    if (readCache()) {
      writeCache({ plugins: state.plugins, apps: state.apps });
    }
  }

  function initDownloads() {
    document.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) {
        return;
      }
      var pluginLink = target.closest("[data-download-plugin]");
      if (pluginLink) {
        bumpCount("plugin", pluginLink.getAttribute("data-download-plugin"));
        return;
      }
      var appLink = target.closest("[data-download-app]");
      if (appLink) {
        bumpCount("app", appLink.getAttribute("data-download-app"));
      }
    });
  }

  function setMeta(property, content) {
    if (!content) {
      return;
    }
    var meta = document.querySelector('meta[property="' + property + '"]') || document.querySelector('meta[name="' + property + '"]');
    if (meta) {
      meta.setAttribute("content", content);
    }
  }

  function updateMeta(title, description, imageURL) {
    document.title = title;
    setMeta("description", description);
    setMeta("og:title", title);
    setMeta("og:description", description);
    setMeta("og:url", window.location.href);
    setMeta("og:type", "article");
    setMeta("twitter:title", title);
    setMeta("twitter:description", description);
    var image = safeUrl(imageURL);
    if (image) {
      setMeta("og:image", image);
      setMeta("twitter:image", image);
    }
  }

  function detailRoot() {
    return document.querySelector("[data-detail-root]");
  }

  function detailError(title, copy) {
    var root = detailRoot();
    if (!root) {
      return;
    }
    clear(root);
    var card = node("div", "card empty-state");
    var iconBox = node("span", "empty-icon");
    iconBox.appendChild(icon("alert"));
    card.appendChild(iconBox);
    card.appendChild(node("h3", null, title));
    card.appendChild(node("p", null, copy));
    var link = node("a", "btn btn-primary", "Back to store");
    link.href = "index.html";
    card.appendChild(link);
    root.appendChild(card);
  }

  function detailLoading() {
    var root = detailRoot();
    if (!root) {
      return;
    }
    clear(root);
    var card = node("div", "card empty-state");
    var iconBox = node("span", "empty-icon");
    iconBox.appendChild(icon("plugin"));
    card.appendChild(iconBox);
    card.appendChild(node("h3", null, "Loading"));
    card.appendChild(node("p", null, "Fetching the latest details from the store."));
    root.appendChild(card);
  }

  function findCachedPlugin(id) {
    var cached = readCache();
    if (!cached) {
      return null;
    }
    applyCatalog(cached.data);
    return state.plugins.filter(function (plugin) {
      return plugin.id === id;
    })[0] || null;
  }

  function findCachedApp(id) {
    var cached = readCache();
    if (!cached) {
      return null;
    }
    applyCatalog(cached.data);
    return state.apps.filter(function (appItem) {
      return appItem.id === id;
    })[0] || null;
  }

  function detailHeader(plugin) {
    var header = node("section", "detail-hero card");
    header.appendChild(media(plugin.screenshotURL, plugin.name + " preview", "detail-shot", plugin));

    var copy = node("div", "detail-copy");
    var chips = node("div", "plugin-chips");
    chips.appendChild(chip(plugin.type));
    chips.appendChild(chip("v" + plugin.version));
    if (plugin.status !== "approved") {
      chips.appendChild(chip(plugin.status, "chip-accent"));
    }
    copy.appendChild(chips);
    copy.appendChild(node("h1", null, plugin.name));
    copy.appendChild(node("p", "plugin-author", "by " + plugin.author));
    if (plugin.description) {
      copy.appendChild(node("p", "detail-description", plugin.description));
    }

    var meta = node("div", "plugin-meta");
    meta.appendChild(ratingNode(plugin));
    var downloads = node("span", "stat");
    downloads.appendChild(icon("download", "stat-icon"));
    var count = node("span", null, formatNumber(plugin.downloadCount));
    count.setAttribute("data-downloads-for", plugin.id);
    downloads.appendChild(count);
    downloads.appendChild(node("span", null, " downloads"));
    meta.appendChild(downloads);
    if (plugin.submittedAt) {
      var date = node("span", "stat");
      date.appendChild(node("span", null, "Published " + formatDate(plugin.submittedAt)));
      meta.appendChild(date);
    }
    copy.appendChild(meta);

    if (plugin.tags.length) {
      var tags = node("div", "effect-chips");
      plugin.tags.forEach(function (tag) {
        tags.appendChild(chip(tag, "chip-small"));
      });
      copy.appendChild(tags);
    }

    var actions = node("div", "detail-actions");
    actions.appendChild(downloadNode(plugin));
    var share = node("button", "btn btn-ghost btn-small", "Share");
    share.type = "button";
    share.appendChild(icon("share"));
    share.addEventListener("click", function () {
      shareLink(share);
    });
    actions.appendChild(share);
    var reportLink = node("a", "btn btn-ghost btn-small", "Report");
    reportLink.href = "#report";
    reportLink.appendChild(icon("alert"));
    actions.appendChild(reportLink);
    copy.appendChild(actions);

    header.appendChild(copy);
    return header;
  }

  function shareLink(button) {
    var url = window.location.href;
    function done() {
      var original = button.innerHTML;
      button.textContent = "Link copied";
      window.setTimeout(function () {
        button.innerHTML = original;
      }, 1800);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(function () {
        window.prompt("Copy this link", url);
      });
    } else {
      window.prompt("Copy this link", url);
    }
  }

  function sectionTitle(chipText, title, copy) {
    var head = node("div", "section-head");
    head.appendChild(chip(chipText));
    head.appendChild(node("h2", null, title));
    if (copy) {
      head.appendChild(node("p", null, copy));
    }
    return head;
  }

  function renderEffects(plugin) {
    if (!plugin.effects.length) {
      return null;
    }
    var section = node("section", "section");
    section.appendChild(sectionTitle("Effects", "Inside the package", "Every effect included in this release."));
    var list = node("ul", "feature-list card panel");
    plugin.effects.forEach(function (effect) {
      var item = node("li");
      item.appendChild(node("span", "feature-dot"));
      item.appendChild(node("span", null, effect));
      list.appendChild(item);
    });
    section.appendChild(list);
    return section;
  }

  function loadPluginVersions(plugin, host) {
    if (!db) {
      clear(host);
      host.appendChild(versionRow(plugin, {
        version: plugin.version,
        changelog: "",
        fileRepoPath: plugin.fileRepoPath,
        submittedAt: plugin.submittedAt
      }, true));
      return;
    }
    var base = db.collection("plugins").doc(plugin.id).collection("versions");
    function renderLoaded(snapshot) {
      var versions = snapshot.docs.map(function (item) {
        return normalizeVersion(Object.assign({ id: item.id }, item.data()));
      }).filter(function (version) {
        return version.status === "approved" || version.status === "";
      }).sort(compareVersions);
      clear(host);
      if (!versions.length) {
        host.appendChild(versionRow(plugin, {
          version: plugin.version,
          changelog: "",
          fileRepoPath: plugin.fileRepoPath,
          submittedAt: plugin.submittedAt
        }, true));
        return;
      }
      versions.forEach(function (version, index) {
        host.appendChild(versionRow(plugin, version, index === 0));
      });
    }

    base.orderBy("submittedAt", "desc").get().then(renderLoaded).catch(function () {
      base.get().then(renderLoaded).catch(function () {
        clear(host);
        host.appendChild(versionRow(plugin, {
          version: plugin.version,
          changelog: "",
          fileRepoPath: plugin.fileRepoPath,
          submittedAt: plugin.submittedAt
        }, true));
      });
    });
  }

  function versionRow(plugin, version, current) {
    var row = node("div", "version-row card panel");
    var head = node("div", "version-head");
    var title = node("strong", null, "v" + version.version);
    if (current) {
      title.appendChild(node("span", "chip chip-small", "Current"));
    }
    head.appendChild(title);
    if (version.submittedAt || version.releaseDate) {
      head.appendChild(node("span", "hint", formatDate(version.submittedAt || version.releaseDate)));
    }
    row.appendChild(head);
    if (version.changelog) {
      row.appendChild(node("p", "version-notes", version.changelog));
    }
    var action = node("a", "btn btn-ghost btn-small");
    action.appendChild(icon("download"));
    action.appendChild(node("span", null, "Download"));
    var url = safeUrl(version.fileRepoPath) || pluginFileUrl(plugin);
    if (!url) {
      action.href = "#";
      action.setAttribute("aria-disabled", "true");
      action.classList.add("is-disabled");
      action.addEventListener("click", function (event) {
        event.preventDefault();
      });
    } else {
      configureDownloadLink(action, url);
      action.setAttribute("data-download-plugin", plugin.id);
    }
    row.appendChild(action);
    return row;
  }

  function renderReviewsSummary(host, reviews) {
    clear(host);
    if (!reviews.length) {
      host.appendChild(node("p", "hint", "No reviews yet. Be the first to review this plugin."));
      return;
    }
    var average = reviews.reduce(function (sum, review) {
      return sum + asNumber(review.stars);
    }, 0) / reviews.length;
    var summary = node("div", "review-summary");
    summary.appendChild(icon("star", "stat-icon"));
    summary.appendChild(node("strong", null, average.toFixed(1)));
    summary.appendChild(node("span", null, reviews.length + (reviews.length === 1 ? " review" : " reviews")));
    host.appendChild(summary);
  }

  function reviewCard(review) {
    var card = node("article", "review-card card panel");
    var head = node("div", "review-head");
    head.appendChild(node("strong", null, review.displayName || "Keyflaw user"));
    var stars = node("span", "review-stars");
    stars.appendChild(icon("star", "stat-icon"));
    stars.appendChild(node("span", null, asNumber(review.stars) + " / 5"));
    head.appendChild(stars);
    card.appendChild(head);
    if (review.comment) {
      card.appendChild(node("p", null, review.comment));
    }
    if (review.updatedAt) {
      card.appendChild(node("span", "hint", formatDate(review.updatedAt)));
    }
    return card;
  }

  function fillReviewForm(reviews) {
    var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
    if (!current || !current.user) {
      return;
    }
    var form = document.querySelector("[data-review-form]");
    if (!form) {
      return;
    }
    var own = reviews.filter(function (review) {
      return review.id === current.user.uid;
    })[0];
    if (!own) {
      return;
    }
    var select = form.querySelector("[name=stars]");
    var comment = form.querySelector("[name=comment]");
    if (select) {
      select.value = String(asNumber(own.stars) || 5);
    }
    if (comment) {
      comment.value = asString(own.comment);
    }
  }

  function loadPluginReviews(plugin, host, summaryHost) {
    if (!db) {
      clear(host);
      host.appendChild(node("p", "hint", "Reviews are unavailable offline."));
      return;
    }
    db.collection("plugins").doc(plugin.id).collection("ratings").orderBy("updatedAt", "desc").limit(50).get().then(function (snapshot) {
      var reviews = snapshot.docs.map(function (item) {
        return Object.assign({ id: item.id }, item.data());
      });
      clear(host);
      renderReviewsSummary(summaryHost, reviews);
      if (!reviews.length) {
        host.appendChild(node("p", "hint", "Reviews will appear here after the first rating."));
      } else {
        reviews.forEach(function (review) {
          host.appendChild(reviewCard(review));
        });
      }
      fillReviewForm(reviews);
    }).catch(function () {
      clear(host);
      host.appendChild(node("p", "hint", "Reviews could not load right now."));
    });
  }

  function bindReviewForm(plugin) {
    var form = document.querySelector("[data-review-form]");
    if (!form) {
      return;
    }
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var message = form.querySelector("[data-review-message]");
      var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
      if (!current || !current.user) {
        message.textContent = "Sign in with Google before posting a review.";
        message.classList.add("is-error");
        return;
      }
      var stars = parseInt(form.querySelector("[name=stars]").value, 10) || 5;
      var comment = form.querySelector("[name=comment]").value.trim();
      message.textContent = "Saving review...";
      message.classList.remove("is-error");
      db.collection("plugins").doc(plugin.id).collection("ratings").doc(current.user.uid).set({
        stars: stars,
        comment: comment,
        displayName: current.user.displayName || current.profile && current.profile.displayName || current.user.email || "Keyflaw user",
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }).then(function () {
        message.textContent = "Review saved.";
        message.classList.remove("is-error");
        var list = document.querySelector("[data-reviews-list]");
        var summary = document.querySelector("[data-review-summary]");
        if (list && summary) {
          loadPluginReviews(plugin, list, summary);
        }
      }).catch(function () {
        message.textContent = "Review could not be saved. Check your account and try again.";
        message.classList.add("is-error");
      });
    });
  }

  function bindReportForm(plugin) {
    var form = document.querySelector("[data-report-form]");
    if (!form) {
      return;
    }
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var message = form.querySelector("[data-report-message]");
      var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
      if (!current || !current.user) {
        message.textContent = "Sign in with Google before sending a report.";
        message.classList.add("is-error");
        return;
      }
      var reason = form.querySelector("[name=reason]").value;
      var details = form.querySelector("[name=details]").value.trim();
      message.textContent = "Sending report...";
      message.classList.remove("is-error");
      db.collection("reports").add({
        pluginId: plugin.id,
        reporterUid: current.user.uid,
        reason: reason,
        details: details,
        status: "open",
        at: firebase.firestore.FieldValue.serverTimestamp()
      }).then(function () {
        form.reset();
        message.textContent = "Report sent. Thank you.";
        message.classList.remove("is-error");
      }).catch(function () {
        message.textContent = "Report could not be sent. Check your account and try again.";
        message.classList.add("is-error");
      });
    });
  }

  function renderPluginDetail(plugin) {
    var root = detailRoot();
    if (!root) {
      return;
    }
    window.document.body.setAttribute("data-view", "plugin");
    updateMeta(plugin.name + " - Keyflaw", plugin.description || "A Keyflaw plugin package.", plugin.screenshotURL);
    var crumbs = document.querySelector(".breadcrumb span:last-child");
    if (crumbs && plugin.name) {
      crumbs.textContent = plugin.name;
    }
    clear(root);
    root.appendChild(detailHeader(plugin));

    var effects = renderEffects(plugin);
    if (effects) {
      root.appendChild(effects);
    }

    var versionsSection = node("section", "section");
    versionsSection.appendChild(sectionTitle("Versions", "Version history", "Download any published release."));
    var versionsHost = node("div", "version-list");
    versionsSection.appendChild(versionsHost);
    root.appendChild(versionsSection);
    loadPluginVersions(plugin, versionsHost);

    var reviewsSection = node("section", "section");
    reviewsSection.appendChild(sectionTitle("Reviews", "What people think", "Ratings from signed-in Keyflaw users."));
    var summaryHost = node("div", "review-summary-host");
    summaryHost.setAttribute("data-review-summary", "");
    reviewsSection.appendChild(summaryHost);
    var reviewsHost = node("div", "review-list");
    reviewsHost.setAttribute("data-reviews-list", "");
    reviewsHost.appendChild(node("p", "hint", "Loading reviews..."));
    reviewsSection.appendChild(reviewsHost);

    var signedOut = node("div", "card panel");
    signedOut.setAttribute("data-auth-signed-out", "");
    signedOut.appendChild(node("h3", null, "Sign in to review"));
    signedOut.appendChild(node("p", null, "Reviews are tied to Google accounts so ratings stay honest."));
    var signIn = node("button", "btn btn-primary", "Sign in with Google");
    signIn.type = "button";
    signIn.setAttribute("data-auth-signin", "");
    signedOut.appendChild(signIn);
    reviewsSection.appendChild(signedOut);

    var reviewForm = node("form", "card panel review-form");
    reviewForm.setAttribute("data-auth-signed-in", "");
    reviewForm.setAttribute("data-review-form", "");
    reviewForm.hidden = true;
    var formTitle = node("h3", null, "Write a review");
    reviewForm.appendChild(formTitle);
    var starsLabel = node("label", "field");
    starsLabel.appendChild(node("span", null, "Rating"));
    var stars = node("select", "select");
    stars.name = "stars";
    [["5", "5 - Excellent"], ["4", "4 - Good"], ["3", "3 - Okay"], ["2", "2 - Needs work"], ["1", "1 - Poor"]].forEach(function (option) {
      var item = node("option", null, option[1]);
      item.value = option[0];
      stars.appendChild(item);
    });
    starsLabel.appendChild(stars);
    reviewForm.appendChild(starsLabel);
    var commentLabel = node("label", "field");
    commentLabel.appendChild(node("span", null, "Comment"));
    var comment = node("textarea", "textarea");
    comment.name = "comment";
    comment.rows = 4;
    comment.maxLength = 1000;
    comment.placeholder = "What should other creators know?";
    commentLabel.appendChild(comment);
    reviewForm.appendChild(commentLabel);
    var reviewSubmit = node("button", "btn btn-primary", "Post review");
    reviewSubmit.type = "submit";
    reviewForm.appendChild(reviewSubmit);
    var reviewMessage = node("p", "hint");
    reviewMessage.setAttribute("data-review-message", "");
    reviewForm.appendChild(reviewMessage);
    reviewsSection.appendChild(reviewForm);
    root.appendChild(reviewsSection);

    var reportSection = node("section", "section");
    reportSection.id = "report";
    var reportDetails = node("details", "card panel report-box");
    reportDetails.appendChild(node("summary", null, "Report this plugin"));
    var reportForm = node("form", "report-form");
    reportForm.setAttribute("data-report-form", "");
    var reasonLabel = node("label", "field");
    reasonLabel.appendChild(node("span", null, "Reason"));
    var reason = node("select", "select");
    reason.name = "reason";
    [["broken", "Broken or unsafe"], ["inappropriate", "Inappropriate content"], ["copyright", "Copyright issue"], ["other", "Other"]].forEach(function (option) {
      var item = node("option", null, option[1]);
      item.value = option[0];
      reason.appendChild(item);
    });
    reasonLabel.appendChild(reason);
    reportForm.appendChild(reasonLabel);
    var detailsLabel = node("label", "field");
    detailsLabel.appendChild(node("span", null, "Details"));
    var details = node("textarea", "textarea");
    details.name = "details";
    details.rows = 3;
    details.maxLength = 1000;
    details.placeholder = "What went wrong?";
    detailsLabel.appendChild(details);
    reportForm.appendChild(detailsLabel);
    var reportSubmit = node("button", "btn btn-ghost", "Send report");
    reportSubmit.type = "submit";
    reportForm.appendChild(reportSubmit);
    var reportMessage = node("p", "hint");
    reportMessage.setAttribute("data-report-message", "");
    reportForm.appendChild(reportMessage);
    reportDetails.appendChild(reportForm);
    reportSection.appendChild(reportDetails);
    root.appendChild(reportSection);

    bindReviewForm(plugin);
    bindReportForm(plugin);
    syncAuthState();
    loadPluginReviews(plugin, reviewsHost, summaryHost);
  }

  function renderAppDetail(appItem) {
    var root = detailRoot();
    if (!root) {
      return;
    }
    window.document.body.setAttribute("data-view", "app");
    updateMeta(appItem.name + " - Keyflaw", appItem.description || "A Keyflaw app release.", appItem.iconURL);
    var crumbs = document.querySelector(".breadcrumb span:last-child");
    if (crumbs && appItem.name) {
      crumbs.textContent = appItem.name;
    }
    clear(root);

    var header = node("section", "detail-hero card app-detail-hero");
    var iconBox = node("div", "detail-app-icon");
    var iconURL = safeUrl(appItem.iconURL);
    if (iconURL) {
      var image = node("img");
      image.src = iconURL;
      image.alt = "";
      image.referrerPolicy = "no-referrer";
      iconBox.appendChild(image);
    } else {
      iconBox.appendChild(icon("app"));
    }
    header.appendChild(iconBox);
    var copy = node("div", "detail-copy");
    copy.appendChild(chip("Android app"));
    copy.appendChild(node("h1", null, appItem.name));
    if (appItem.description) {
      copy.appendChild(node("p", "detail-description", appItem.description));
    }
    var meta = node("div", "plugin-meta");
    var downloads = node("span", "stat");
    downloads.appendChild(icon("download", "stat-icon"));
    var count = node("span", null, formatNumber(appItem.downloadCount));
    count.setAttribute("data-downloads-for", appItem.id);
    downloads.appendChild(count);
    downloads.appendChild(node("span", null, " downloads"));
    meta.appendChild(downloads);
    copy.appendChild(meta);
    var actions = node("div", "detail-actions");
    var share = node("button", "btn btn-ghost btn-small", "Share");
    share.type = "button";
    share.appendChild(icon("share"));
    share.addEventListener("click", function () {
      shareLink(share);
    });
    actions.appendChild(share);
    copy.appendChild(actions);
    header.appendChild(copy);
    root.appendChild(header);

    var versionsSection = node("section", "section");
    versionsSection.appendChild(sectionTitle("Releases", "Version history", "Every published APK with its changelog."));
    var versionsHost = node("div", "app-detail-versions");
    versionsHost.appendChild(node("p", "hint", "Loading versions..."));
    versionsSection.appendChild(versionsHost);
    root.appendChild(versionsSection);

    var versions = appItem.versions.slice();
    if (versions.length) {
      renderAppVersions(versionsHost, versions, appItem.id);
    } else {
      loadAppVersions(appItem.id).then(function (loaded) {
        appItem.versions = loaded;
        renderAppVersions(versionsHost, loaded, appItem.id);
      }).catch(function () {
        versionsHost.replaceChildren(node("p", "hint", "Versions could not load right now."));
      });
    }
  }

  function loadDetail() {
    var params = new URLSearchParams(window.location.search);
    var id = (params.get("id") || "").trim();
    if (!id) {
      if (view === "app") {
        detailError("Missing app id", "Open an app from the store to see its release history.");
      } else {
        detailError("Missing plugin id", "Open a plugin from the store to see its details.");
      }
      return;
    }
    var cachedRecord = readCache();
    var cacheFresh = cachedRecord && Date.now() - cachedRecord.at < CACHE_TTL;

    if (view === "app") {
      var cachedApp = findCachedApp(id);
      if (cachedApp) {
        renderAppDetail(cachedApp);
        if (cacheFresh || !db) {
          return;
        }
      } else if (!db) {
        detailError("App unavailable offline", "Reconnect to load this app release.");
        return;
      } else {
        detailLoading();
      }
      db.collection("apps").doc(id).get().then(function (snapshot) {
        if (!snapshot.exists) {
          throw new Error("missing");
        }
        var appItem = normalizeApp(Object.assign({ id: snapshot.id }, snapshot.data()));
        renderAppDetail(appItem);
      }).catch(function () {
        if (!cachedApp) {
          detailError("App not found", "This app is not published or the link is no longer valid.");
        }
      });
      return;
    }

    var cachedPlugin = findCachedPlugin(id);
    if (cachedPlugin && cachedPlugin.status === "approved") {
      renderPluginDetail(cachedPlugin);
      if (cacheFresh || !db) {
        return;
      }
    } else if (!db) {
      detailError("Plugin unavailable offline", "Reconnect to load this plugin.");
      return;
    } else {
      detailLoading();
    }

    db.collection("plugins").doc(id).get().then(function (snapshot) {
      if (!snapshot.exists) {
        throw new Error("missing");
      }
      var plugin = normalizePlugin(Object.assign({ id: snapshot.id }, snapshot.data()));
      if (plugin.status !== "approved") {
        throw new Error("unpublished");
      }
      renderPluginDetail(plugin);
    }).catch(function () {
      if (!cachedPlugin || cachedPlugin.status !== "approved") {
        detailError("Plugin not found", "This plugin is not published or the link is no longer valid.");
      }
    });
  }

  function initCatalog() {
    initCatalogControls();
    loadCatalog();
  }

  function syncAuthState() {
    var current = window.KeyflawAuth && window.KeyflawAuth.current ? window.KeyflawAuth.current() : null;
    var signedIn = Boolean(current && current.user);
    document.querySelectorAll("[data-auth-signed-out]").forEach(function (element) {
      element.hidden = signedIn;
    });
    document.querySelectorAll("[data-auth-signed-in]").forEach(function (element) {
      element.hidden = !signedIn;
    });
    document.querySelectorAll("[data-auth-admin]").forEach(function (element) {
      element.hidden = !signedIn || !current.isAdmin;
    });
    document.querySelectorAll("[data-auth-nonadmin]").forEach(function (element) {
      element.hidden = !signedIn || current.isAdmin;
    });
  }

  function init() {
    initDownloads();
    document.addEventListener("keyflaw:auth", syncAuthState);
    if (view === "plugin" || view === "app") {
      loadDetail();
    } else {
      initCatalog();
      window.addEventListener("pageshow", function (event) {
        if (event.persisted) {
          loadCatalog();
        }
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
