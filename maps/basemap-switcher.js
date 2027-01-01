/**
 * basemap-switcher.js  (v3.29: the other plate's map is found even when the plate declares it as a top-level const/let (not on window); v3.28: force same zoom+centre on plate swipe (expose __BMS_MAP__, stronger finder, keep-alive); v3.27: other plate measured and aligned on screen tile by tile, plate comparison closes cleanly when leaving full screen; v3.26: plates registered to the exact same screen pixel when compared; v3.25: plate list grouped by the atlas sections, exact scale lock when comparing plates; v3.24: every basemap zooms to 22, enlarging its last real tiles; v3.23: Fast zoom by default, quicker tile updates, more tiles kept in memory; v3.22: fewer Esri reloads and depth checks, gap cover restored for Esri; v3.21: zoom stops at each basemap's own limit; v3.20: Esri World Imagery zoom stops at its own deepest real level for the place in view, no underlay or stretched tiles; map plates listed in full screen (switch, or compare two with Swipe); Sentinel-2 series removed; quick-look underlay and grey-tile repair for Esri / Wayback; tray in full screen only, Wayback to zoom 19+ with no blank tiles, faster tile loading; tile retry; sharper PNG/PDF, fixed-step zoom speed; reliable download with progress and atlas fallback; full screen keeps the layers panel, zoom speed control; Download loads map-export.js on demand; Tools menu fits short maps; PNG/PDF download; full screen; black icon buttons; basemaps, year-wise imagery comparison and measuring tools)
 * ---------------------------------------------------------------
 * Injected into every map plate from the atlas index.html.
 * Adds basemaps and year-wise imagery comparison to whatever
 * Leaflet map already exists in the plate. No API keys needed.
 * Only basemaps and year-wise imagery (Esri Wayback) are offered;
 * thematic map layers have been removed.
 */
(function () {
  'use strict';

  // Guard per map rather than per window: multiple atlas plates can share a page.

  // ===============================================================
  // CONFIG - edit these if something does not load
  // ===============================================================

  // --- Esri Wayback ---
  var WAYBACK_CONFIG_URL =
    'https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json';
  var WAYBACK_TILE_URL =
    'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{rel}/{z}/{y}/{x}';
  var WAYBACK_YEARS = [2014, 2016, 2018, 2020, 2022];
  // Wayback tiles go up to zoom 19; deeper than that they are enlarged.
  var WAYBACK_NATIVE_ZOOM = 19;
  var WAYBACK_VIEW_MAX_ZOOM = 22;
  // If the plate limits the map to a shallower zoom, raise it so the deep zoom of these layers can be used.
  var RAISE_MAP_MAX_ZOOM = true;

  // --- Esri World Imagery depth ---
  // Esri's tilemap says which tiles really exist. Deeper than that, the last real tile is enlarged.
  var ESRI_TILEMAP_URL =
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tilemap/{z}/{y}/{x}/8/8';
  var ESRI_SAFE_ZOOM = 17;   // used only if the tilemap cannot be read
  var ESRI_TOP_ZOOM = 23;
  var WAYBACK_CACHE_KEY = 'vaigai_wayback_v1';
  var WAYBACK_CACHE_DAYS = 7;

  // --- NASA GIBS daily true colour ---
  // Terra/MODIS stopped collecting new data on 1 Dec 2026 (black tiles after that),
  // so this uses NOAA-20 / VIIRS. Fallbacks if needed: VIIRS_NOAA21_CorrectedReflectance_TrueColor
  // or VIIRS_SNPP_CorrectedReflectance_TrueColor.
  var GIBS_LAYER = 'VIIRS_NOAA20_CorrectedReflectance_TrueColor';
  // Today's image is still being processed, so use a daily image a couple of days old.
  var GIBS_DAYS_BACK = 2;

  // --- Elevation tiles (open Terrarium format, AWS) used for the elevation and profile tools ---
  var TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

  // --- map-export.js (used by Download PNG / PDF) ---
  // Leave empty to auto-find it: first in the same folder as this script, then next to the page.
  // Or set an explicit path/URL, e.g. '../js/map-export.js'
  var MAP_EXPORT_URL = '';
  var SELF_SRC = (document.currentScript && document.currentScript.src) || '';
  // Give up on a stuck map capture after this long (large plates can take a while)
  var EXPORT_TIMEOUT_MS = 120000;
  // Download PNG / PDF: fetch tiles at double detail during the capture for a sharper image.
  // Only used where deeper tiles exist and the requested zoom stays at or below SHARP_MAX_URL_ZOOM.
  var SHARP_EXPORT = true;
  var SHARP_MAX_URL_ZOOM = 16;
  // Side panel tray (FULL SCREEN ONLY): the plate's layers / sites panel slides in and out. Leave TRAY_SELECTOR empty to
  // auto-detect it, or set it, e.g. '#sidebar'.
  var TRAY_ENABLED = true;
  var TRAY_SELECTOR = '';

  // --- PDF library for the Download PDF item (loaded only when used) ---
  var JSPDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';

  // --- Analysis library (loaded only when you press Analyze) ---
  var TURF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/Turf.js/6.5.0/turf.min.js';

  // Options shared by all tile layers: lighter on network and memory.
  var TILE_PERF = {
    updateWhenZooming: false,
    updateWhenIdle: false,      // load tiles while the map is being moved, not only after it stops
    updateInterval: 50,
    keepBuffer: 4
    // Do not force crossOrigin on every provider: many public tile servers do not
    // send CORS headers. The Terrarium DEM loader sets crossOrigin explicitly.
  };

  // ===============================================================
  // Small helpers
  // ===============================================================

  function extend(a, b) {
    var o = {}, k;
    for (k in a) o[k] = a[k];
    for (k in b) o[k] = b[k];
    return o;
  }

  function tile(url, opts) { return L.tileLayer(url, extend(TILE_PERF, opts)); }
  function wms(url, opts) { return L.tileLayer.wms(url, extend(TILE_PERF, opts)); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function icon(paths) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
  }

  function safeHttpUrl(u) {
    try {
      var p = new URL(String(u || ''));
      return (p.protocol === 'https:' || p.protocol === 'http:') ? p.href : '#';
    } catch (e) { return '#'; }
  }

  function fmtDist(m) {
    return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(2) + ' km';
  }

  function fmtArea(m2) {
    return (m2 / 1e4).toFixed(1) + ' ha (' + (m2 / 1e6).toFixed(3) + ' km²)';
  }

  function fetchWithTimeout(url, opts, ms) {
    opts = opts || {};
    var parentSignal = opts.signal || null;
    var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    var signal = ctrl ? ctrl.signal : parentSignal;
    var onParentAbort = null;
    if (ctrl && parentSignal) {
      if (parentSignal.aborted) ctrl.abort();
      else {
        onParentAbort = function () { ctrl.abort(); };
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
    }
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 9000);
    var requestOpts = extend(opts, { signal: signal });
    return fetch(url, requestOpts).finally(function () {
      clearTimeout(timer);
      if (parentSignal && onParentAbort) parentSignal.removeEventListener('abort', onParentAbort);
    });
  }

  var scriptPromises = {};
  function loadScript(src) {
    if (scriptPromises[src]) return scriptPromises[src];
    scriptPromises[src] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = function () { delete scriptPromises[src]; reject(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
    return scriptPromises[src];
  }

  function loadTurf() {
    if (window.turf) return Promise.resolve(window.turf);
    return loadScript(TURF_URL).then(function () { return window.turf; });
  }

  function preconnect(url) {
    try {
      var l = document.createElement('link');
      l.rel = 'preconnect';
      l.href = url;
      l.crossOrigin = '';
      document.head.appendChild(l);
    } catch (e) { /* ignore */ }
  }

  function injectCss() {
    var layersIcon = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23fff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 3 2.5 8 12 13l9.5-5z'/%3E%3Cpath d='m2.5 12.5 9.5 5 9.5-5'/%3E%3Cpath d='m2.5 16.5 9.5 5 9.5-5' opacity='.6'/%3E%3C/svg%3E\")";
    var css =
      // ---- palette (light) ----
      ':root{--bms-btn:32px;--bms-bg:#fff;--bms-bg2:#f1f3f5;--bms-line:#d5dbe1;--bms-text:#1f2933;--bms-mute:#6b7785;--bms-accent:#f5a524;--bms-accent-text:#8a5200;}' +

      // ---- layers control ----
      '.leaflet-control-layers,.leaflet-touch .leaflet-control-layers{background:var(--bms-bg);color:var(--bms-text);' +
      'border:1px solid var(--bms-line);border-radius:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);font:12.5px/1.35 system-ui,sans-serif;}' +
      '.leaflet-control-layers .leaflet-control-layers-toggle,.leaflet-retina .leaflet-control-layers .leaflet-control-layers-toggle{' +
      'width:var(--bms-btn);height:var(--bms-btn);border-radius:9px;background-color:#111;background-image:' + layersIcon + ';background-size:17px 17px;' +
      'background-repeat:no-repeat;background-position:center;transition:background-color .15s;}' +
      '.leaflet-control-layers .leaflet-control-layers-toggle:hover{background-color:#333;}' +
      '.leaflet-control-layers:not(.leaflet-control-layers-expanded),.leaflet-touch .leaflet-control-layers:not(.leaflet-control-layers-expanded){background:#111;border-color:#111;}' +
      '.leaflet-control-layers-expanded{padding:6px 10px 8px 6px;}' +
      '.leaflet-control-layers-list{max-height:62vh;overflow-y:auto;scrollbar-width:thin;}' +
      '.leaflet-control-layers-separator{border-top:1px solid var(--bms-line);}' +
      '.leaflet-control-layers label{display:block;margin:1px 0;padding:4px 8px;border-radius:6px;cursor:pointer;}' +
      '.leaflet-control-layers label:hover{background:var(--bms-bg2);}' +
      '.leaflet-control-layers label:has(input:checked){background:rgba(245,165,36,.18);color:var(--bms-accent-text);}' +
      '.leaflet-control-layers-selector{accent-color:#e08a00;}' +
      '.bms-purpose{display:block;margin-left:20px;font-size:11px;font-style:normal;color:var(--bms-mute);line-height:1.3;}' +
      '.bms-group{font:600 10.5px system-ui,sans-serif;letter-spacing:.05em;text-transform:uppercase;color:#fff;' +
      'background:#546e7a;padding:5px 8px;margin:8px 0 4px -6px;white-space:normal;line-height:1.3;border-radius:0 5px 5px 0;}' +

      // ---- zoom buttons to match ----
      '.leaflet-bar:not(.bms-tools),.leaflet-touch .leaflet-bar:not(.bms-tools){border:1px solid var(--bms-line);border-radius:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);overflow:hidden;}' +
      '.leaflet-bar:not(.bms-tools) a{background-color:var(--bms-bg);color:#111;border-bottom:1px solid var(--bms-line);}' +
      '.leaflet-bar:not(.bms-tools) a:hover{background-color:var(--bms-bg2);}' +

      // ---- single Tools icon + pop-out menu ----
      '.bms-tools,.leaflet-touch .bms-tools{position:relative;background:#111;border:1px solid #111!important;' +
      'border-radius:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);}' +
      '.bms-tools .bms-tools-toggle{display:flex;align-items:center;justify-content:center;width:var(--bms-btn);height:var(--bms-btn);padding:0;border:0;' +
      'border-radius:9px;background:#111;color:#fff;cursor:pointer;transition:background .15s;}' +
      '.bms-tools .bms-tools-toggle:hover{background:#333;}' +
      '.bms-tools .bms-tools-toggle.bms-on{background:var(--bms-accent);color:#111;}' +
      '.bms-tools-menu{display:none;position:absolute;right:calc(100% + 8px);left:auto;top:-1px;min-width:150px;background:var(--bms-bg);' +
      'border:1px solid var(--bms-line);border-radius:10px;box-shadow:0 4px 14px rgba(0,0,0,.3);overflow-x:hidden;overflow-y:auto;scrollbar-width:thin;z-index:1200;}' +
      '.bms-tools-menu.bms-open{display:flex;flex-direction:column;}' +
      '.bms-tools-menu button{display:flex;align-items:center;gap:9px;font:500 12.5px/1 system-ui,sans-serif;padding:10px 14px 10px 11px;' +
      'border:0;border-bottom:1px solid var(--bms-line);border-left:3px solid transparent;background:var(--bms-bg);color:var(--bms-text);' +
      'cursor:pointer;text-align:left;white-space:nowrap;transition:background .15s;}' +
      '.bms-tools-menu button svg{flex:none;}' +
      '.bms-tools-menu button:last-child{border-bottom:0;}' +
      '.bms-tools-menu button:hover{background:var(--bms-bg2);}' +
      '.bms-tools-menu button.bms-on{background:rgba(245,165,36,.18);color:var(--bms-accent-text);border-left-color:var(--bms-accent);font-weight:600;}' +
      '.bms-tools button:focus-visible{outline:2px solid var(--bms-accent);outline-offset:-2px;}' +

      // ---- tool panel (measure, elevation, swipe) ----
      '.bms-panel{position:absolute;left:10px;bottom:30px;z-index:1000;width:300px;max-width:calc(100% - 90px);' +
      'background:rgba(255,255,255,.97);color:var(--bms-text);border:1px solid var(--bms-line);border-radius:10px;' +
      'box-shadow:0 2px 10px rgba(0,0,0,.3);font:12.5px/1.5 system-ui,sans-serif;}' +
      '.bms-panel-title{font-weight:600;padding:8px 12px;border-bottom:1px solid var(--bms-line);border-left:3px solid var(--bms-accent);' +
      'border-radius:10px 10px 0 0;}' +
      '.bms-panel-body{padding:9px 12px;max-height:40vh;overflow-y:auto;scrollbar-width:thin;}' +
      '.bms-panel-body small{color:var(--bms-mute);}' +
      '.bms-panel-body select,.bms-panel-body input{font:12.5px system-ui,sans-serif;max-width:100%;background:#fff;' +
      'color:var(--bms-text);border:1px solid var(--bms-line);border-radius:5px;padding:3px 6px;}' +
      '.bms-panel-btns{display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;border-top:1px solid var(--bms-line);}' +
      '.bms-panel-btns button{font:500 12px system-ui,sans-serif;padding:4px 11px;cursor:pointer;color:var(--bms-text);' +
      'background:var(--bms-bg2);border:1px solid var(--bms-line);border-radius:6px;}' +
      '.bms-panel-btns button:hover{border-color:var(--bms-accent);color:var(--bms-accent-text);}' +
      '.bms-sw-box{width:260px;max-width:calc(50% - 16px);}.bms-sw-box select{width:100%;}' +
      '.bms-sw-box-right{left:auto;right:10px;}' +
      '.bms-res{margin-top:6px;padding-top:6px;border-top:1px dashed var(--bms-line);}' +

      '@media (max-height:480px){.bms-tools-menu button{padding:7px 12px 7px 10px;}}' +

      // ---- side tray (the plate's own layers / sites panel) ----
      '.bms-tray{position:fixed!important;top:0!important;bottom:0!important;height:auto!important;max-height:none!important;' +
      'width:var(--bms-tray-w,320px)!important;min-width:0!important;max-width:88vw!important;margin:0!important;box-sizing:border-box!important;' +
      'overflow-x:hidden!important;overflow-y:auto!important;z-index:1600!important;transition:transform .25s ease,box-shadow .25s ease;box-shadow:none;}' +
      '.bms-tray-left{left:0!important;right:auto!important;transform:translateX(-104%);}' +
      '.bms-tray-right{right:0!important;left:auto!important;transform:translateX(104%);}' +
      '.bms-tray.bms-tray-open{transform:translateX(0);box-shadow:0 0 28px rgba(0,0,0,.4);}' +
      '.bms-tray-handle{position:fixed;top:112px;z-index:1601;display:flex;flex-direction:column;align-items:center;gap:7px;width:30px;' +
      'padding:10px 0;border:0;background:#111;color:#fff;cursor:pointer;font:600 10.5px system-ui,sans-serif;' +
      'box-shadow:0 2px 10px rgba(0,0,0,.35);transition:left .25s ease,right .25s ease;}' +
      '.bms-tray-handle:hover{background:#333;}' +
      '.bms-tray-handle span{writing-mode:vertical-rl;letter-spacing:.08em;text-transform:uppercase;}' +
      '.bms-handle-left{left:0;border-radius:0 10px 10px 0;}' +
      '.bms-handle-left.bms-tray-open{left:min(var(--bms-tray-w,320px),88vw);}' +
      '.bms-handle-right{right:0;border-radius:10px 0 0 10px;}' +
      '.bms-handle-right.bms-tray-open{right:min(var(--bms-tray-w,320px),88vw);}' +

      // ---- export status message (attached to the page, not the map, so it is never captured) ----
      '.bms-exp-status{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483000;display:flex;align-items:center;gap:12px;' +
      'max-width:min(580px,92vw);padding:10px 14px;border-radius:10px;background:#111;color:#fff;font:13px/1.45 system-ui,sans-serif;' +
      'box-shadow:0 4px 18px rgba(0,0,0,.45);border-left:4px solid var(--bms-accent);}' +
      '.bms-exp-status.bms-ok{border-left-color:#3fb950;}' +
      '.bms-exp-status.bms-err{border-left-color:#e5484d;}' +
      '.bms-exp-status button{flex:none;background:transparent;border:1px solid #666;color:#fff;border-radius:6px;padding:2px 9px;cursor:pointer;font:12px system-ui,sans-serif;}' +

      // ---- map plates: list in the layer control + compare two plates (full screen only) ----
      '.bms-plates-sec{display:none;}' +
      '.bms-fs .bms-plates-sec{display:block;}' +
      '.bms-plates-sub{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:8px 0 2px;padding:3px 8px;border-bottom:1px solid var(--bms-line);' +
      'color:#37474f;font:700 11.5px/1.3 system-ui,sans-serif;}' +
      '.bms-plates-sub small{flex:none;color:var(--bms-mute);font-weight:500;font-size:10.5px;}' +
      '.bms-plate-item{display:flex;align-items:baseline;gap:8px;width:100%;box-sizing:border-box;margin:1px 0;padding:5px 8px;border:0;border-radius:6px;' +
      'background:transparent;color:var(--bms-text);cursor:pointer;text-align:left;font:12.5px/1.3 system-ui,sans-serif;}' +
      '.bms-plate-item b{flex:none;min-width:20px;color:var(--bms-mute);font-weight:600;}' +
      '.bms-plate-item:hover{background:var(--bms-bg2);}' +
      '.bms-plate-current{background:rgba(245,165,36,.18);color:var(--bms-accent-text);cursor:default;}' +
      '.bms-plate-current b{color:var(--bms-accent-text);}' +
      '.bms-swipe-plate{position:absolute;top:0;left:0;width:100%;height:100%;border:0;z-index:900;background:#fff;}' +
      '.bms-plate-badge{position:absolute;top:10px;z-index:950;max-width:34%;padding:5px 10px;border-radius:8px;background:rgba(17,17,17,.84);' +
      'color:#fff;font:600 12px/1.3 system-ui,sans-serif;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.35);}' +
      '.bms-badge-left{left:54px;}.bms-badge-right{right:54px;text-align:right;}' +

      // ---- hide controls while the map is captured for download ----
      '.bms-capturing .leaflet-control-layers,.bms-capturing .bms-tools,.bms-capturing .bms-panel,' +
      '.bms-capturing .bms-notice,.bms-capturing .bms-swipe,.bms-capturing .bms-swipe-plate,.bms-capturing .bms-plate-badge{visibility:hidden!important;}' +
      '.bms-tools-menu button.bms-first-dl{border-top:2px solid var(--bms-line);}' +

      // ---- full screen ----
      '.leaflet-container:fullscreen,.leaflet-container:-webkit-full-screen{width:100%!important;height:100%!important;}' +
      '.leaflet-container.bms-pseudo-fs{position:fixed!important;top:0!important;left:0!important;right:0!important;bottom:0!important;' +
      'width:100%!important;height:100%!important;z-index:99999!important;margin:0!important;}' +

      // ---- swipe handle ----
      '.bms-swipe{position:absolute;top:0;bottom:0;width:4px;margin-left:-2px;background:#fff;' +
      'box-shadow:0 0 4px rgba(0,0,0,.6);z-index:1000;cursor:ew-resize;touch-action:none;}' +
      '.bms-swipe:after{content:"\\21C6";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);' +
      'width:30px;height:30px;line-height:30px;text-align:center;border-radius:50%;background:#fff;color:#111;' +
      'box-shadow:0 0 4px rgba(0,0,0,.6);font-size:16px;}';
    var st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);
  }

  function waitForMap(callback, attempts) {
    attempts = attempts || 0;
    if (attempts > 60) {
      console.warn('[basemap-switcher] No Leaflet map found after waiting');
      return;
    }
    var m = (typeof map !== 'undefined' && map instanceof L.Map) ? map :
            (window.map instanceof L.Map ? window.map : null);
    if (m) { callback(m); return; }
    setTimeout(function () { waitForMap(callback, attempts + 1); }, 100);
  }

  function whenReady(map, fn) {
    var started = false;
    function go() {
      if (started) return;
      started = true;
      if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: 1200 });
      else setTimeout(fn, 150);
    }
    var el = map.getContainer();
    if (typeof IntersectionObserver === 'function' && el) {
      var io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) { io.disconnect(); go(); return; }
        }
      });
      io.observe(el);
    } else {
      go();
    }
  }

  // ---------------- Wayback cache helpers ----------------
  function readWaybackCache() {
    try {
      var raw = localStorage.getItem(WAYBACK_CACHE_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (Date.now() - obj.t > WAYBACK_CACHE_DAYS * 86400000) return null;
      return obj.items && obj.items.length ? obj.items : null;
    } catch (e) { return null; }
  }

  function writeWaybackCache(items) {
    try {
      localStorage.setItem(WAYBACK_CACHE_KEY, JSON.stringify({ t: Date.now(), items: items }));
    } catch (e) { /* storage blocked or full */ }
  }

  function pickWaybackItems(cfg) {
    var items = [];
    Object.keys(cfg).forEach(function (rel) {
      var title = (cfg[rel] && cfg[rel].itemTitle) || '';
      var m = /(\d{4}-\d{2}-\d{2})/.exec(title);
      if (m) items.push({ rel: rel, date: m[1] });
    });
    if (!items.length) throw new Error('No Wayback items parsed');
    items.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var chosen = [];
    WAYBACK_YEARS.forEach(function (year) {
      for (var i = 0; i < items.length; i++) {
        if (items[i].date.slice(0, 4) === String(year)) { chosen.push(items[i]); break; }
      }
    });
    chosen.push(items[items.length - 1]);
    return chosen;
  }

  // ===============================================================
  // Terrarium elevation tiles: bounded concurrency + cache
  // ===============================================================
  var terrCache = {};
  var terrKeys = [];
  var terrActive = 0;
  var terrQueue = [];
  var TERR_MAX_CONCURRENCY = 4;

  function drainTerrQueue() {
    while (terrActive < TERR_MAX_CONCURRENCY && terrQueue.length) {
      var job = terrQueue.shift();
      terrActive++;
      job();
    }
  }

  function loadTerrTile(z, x, y) {
    var n = Math.pow(2, z);
    x = ((x % n) + n) % n;
    if (y < 0 || y >= n) return Promise.resolve(null);
    var key = z + '/' + x + '/' + y;
    if (terrCache[key]) return terrCache[key];

    var p = new Promise(function (resolve) {
      function run() {
        var img = new Image();
        var done = false;
        var timer = setTimeout(function () {
          if (done) return;
          done = true;
          terrActive--;
          drainTerrQueue();
          resolve(null);
        }, 7000);
        img.crossOrigin = 'anonymous';
        img.onload = function () {
          if (done) return;
          done = true;
          clearTimeout(timer);
          terrActive--;
          drainTerrQueue();
          try {
            var c = document.createElement('canvas');
            c.width = c.height = 256;
            var ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0);
            resolve(ctx.getImageData(0, 0, 256, 256).data);
          } catch (e) { resolve(null); }
        };
        img.onerror = function () {
          if (done) return;
          done = true;
          clearTimeout(timer);
          terrActive--;
          drainTerrQueue();
          resolve(null);
        };
        img.src = TERRARIUM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      }
      terrQueue.push(run);
      drainTerrQueue();
    });

    terrCache[key] = p;
    terrKeys.push(key);
    if (terrKeys.length > 40) delete terrCache[terrKeys.shift()];
    return p;
  }

  function terrElev(d, i) {
    return d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  }

  function getElevation(lat, lng, z) {
    var n = Math.pow(2, z);
    var xf = (lng + 180) / 360 * n;
    var lr = lat * Math.PI / 180;
    var yf = (1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n;
    var tx = Math.floor(xf), ty = Math.floor(yf);
    var px = Math.min(255, Math.max(0, Math.floor((xf - tx) * 256)));
    var py = Math.min(255, Math.max(0, Math.floor((yf - ty) * 256)));
    return loadTerrTile(z, tx, ty).then(function (d) {
      return d ? terrElev(d, py * 256 + px) : null;
    });
  }

  // ===============================================================
  // Site marker collection (used by the analysis helpers)
  // ===============================================================
  function collectPoints(map) {
    var out = [];
    map.eachLayer(function (l) {
      if (out.length >= 4000 || l._bmsOwn) return;
      if (l instanceof L.Marker || l instanceof L.CircleMarker) {
        var ll = l.getLatLng && l.getLatLng();
        if (ll) out.push(ll);
      }
    });
    return out;
  }

  // ===============================================================
  // Main
  // ===============================================================
  function addBasemapSwitcher(map) {
    if (map._vaigaiBasemapSwitcherAdded) return;
    map._vaigaiBasemapSwitcherAdded = true;

    // Expose the map so plate comparison (swipe) can lock scale reliably across plates
    try {
      window.__BMS_MAP__ = map;
      if (!window.map) window.map = map;
    } catch (e) {}

    injectCss();

    var notice = null;
    function showNotice(text, ms) {
      if (!notice) {
        notice = document.createElement('div');
        notice.className = 'bms-notice';
        notice.style.cssText =
          'position:absolute;left:50%;bottom:28px;transform:translateX(-50%);' +
          'z-index:1100;background:rgba(0,0,0,0.78);color:#fff;max-width:80%;' +
          'font:12px/1.4 sans-serif;padding:6px 12px;border-radius:4px;' +
          'pointer-events:none;transition:opacity .4s;opacity:0;text-align:center;';
        map.getContainer().appendChild(notice);
      }
      notice.textContent = text;
      notice.style.opacity = '1';
      clearTimeout(notice._timer);
      notice._timer = setTimeout(function () { notice.style.opacity = '0'; }, ms || 4000);
    }

    // Makes a tile layer more dependable.
    //  - A failed tile is tried again (twice) before it counts as failed; a failure is reported once, with
    //    the tile address in the console.
    //  - opts.tileFallback: a tile that does not exist at this zoom (common deep in rural areas, or for older
    //    Wayback releases) is built from the best tile found at a coarser zoom and enlarged, so there are no
    //    blank squares. If the real tile turns up later, it replaces the enlarged one.
    function loadCorsImage(url, cb) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () { cb(img); };
      img.onerror = function () { cb(null); };
      img.src = url;
    }

    // Esri answers with a plain grey "Map data not yet available" picture (a normal 200 reply, so no error)
    // where it has no imagery at a deep zoom. Recognise it: almost no colour, almost no contrast, light grey.
    // Returns true / false, or null when the browser does not allow reading the picture (no CORS).
    function looksLikeNoData(img) {
      try {
        var c = document.createElement('canvas');
        c.width = c.height = 24;
        var ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, 24, 24);
        var d = ctx.getImageData(0, 0, 24, 24).data, n = 576, sum = 0, sumSq = 0, sat = 0;
        for (var i = 0; i < d.length; i += 4) {
          var l = (d[i] + d[i + 1] + d[i + 2]) / 3;
          sum += l; sumSq += l * l;
          sat += Math.max(Math.abs(d[i] - d[i + 1]), Math.abs(d[i + 1] - d[i + 2]));
        }
        var mean = sum / n, sd = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
        return (sat / n) < 5 && sd < 14 && mean > 170 && mean < 250;
      } catch (e) { return null; }
    }

    // These servers allow reading tile pixels (CORS). If one ever does not, switch that off instead of breaking the layer.
    function corsProbe(layer) {
      if (layer._bmsProbed) return;
      layer._bmsProbed = true;
      var url;
      try { url = L.Util.template(layer._url, { x: 3, y: 3, z: 3, s: 'a', r: '' }); } catch (e) { return; }
      loadCorsImage(url, function (ok) {
        if (ok) return;
        var plain = new Image();
        plain.onload = function () {
          layer.options.crossOrigin = false;
          layer._bmsNoPixels = true;
          if (layer._map) layer.redraw();
          console.info('[basemap-switcher] this tile server does not allow pixel access; grey-tile detection is off for it.');
        };
        plain.src = url;
      });
    }

    // A blurry, low-detail copy of the same imagery kept underneath (one tile = 4 x 4 normal tiles, loaded from two
    // zoom levels up). Where a sharp tile has not arrived yet, this shows instead of a grey square.
    function attachUnderlay(layer) {
      var o = layer.options;
      var under = L.tileLayer(layer._url, {
        tileSize: 1024, zoomOffset: -2, minZoom: 4, maxZoom: o.maxZoom, maxNativeZoom: o.maxNativeZoom,
        updateWhenIdle: false, updateWhenZooming: false, updateInterval: 100, keepBuffer: 3,
        className: 'bms-underlay', zIndex: 0, attribution: ''
      });
      under._bmsUnderlay = true;
      layer.on('add', function () { if (!map.hasLayer(under)) under.addTo(map); });
      layer.on('remove', function () { if (map.hasLayer(under)) map.removeLayer(under); });
      return under;
    }

    function coverWithParent(layer, coords, cb) {
      var o = layer.options;
      if (o.tms || !layer._url) { cb(null); return; }
      var urlZ = coords.z + (o.zoomOffset || 0);
      var sub = (o.subdomains || 'a')[0];
      (function attempt(k) {
        if (k > 5 || urlZ - k < 0) { cb(null); return; }
        var px = coords.x >> k, py = coords.y >> k, url;
        try { url = L.Util.template(layer._url, { x: px, y: py, z: urlZ - k, s: sub, r: '' }); } catch (e) { cb(null); return; }
        loadCorsImage(url, function (img) {
          if (!img) { attempt(k + 1); return; }                  // not there either: look one level further up
          if (layer._bmsDetect && !layer._bmsNoPixels && looksLikeNoData(img) === true) { attempt(k + 1); return; }
          try {
            var size = img.naturalWidth || 256, part = size / (1 << k);
            var c = document.createElement('canvas');
            c.width = c.height = size;
            var ctx = c.getContext('2d');
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, (coords.x - (px << k)) * part, (coords.y - (py << k)) * part, part, part, 0, 0, size, size);
            cb(c.toDataURL('image/jpeg', 0.92));
          } catch (err) { cb(null); }
        });
      })(1);
    }

    function warnOnce(layer, label, opts) {
      opts = opts || {};
      var warned = false;
      function warnNow(tileUrl) {
        if (warned) return;
        warned = true;
        console.warn('[basemap-switcher] Tiles failed to load for: ' + label + (tileUrl ? ' (example: ' + tileUrl + ')' : '') +
          '. The service may be offline, blocked, or have no data here.');
        showNotice('"' + label + '" did not load here (service offline, blocked, or no coverage). It was tried again.', 6000);
      }
      function failedForGood(e) {
        warnNow(e.tile ? e.tile.getAttribute('src') : '');
      }
      function retryOrFail(e) {
        var t = e.tile, tries = t._bmsTries || 0;
        if (tries < 2) {                                         // transient problem: try the same tile again
          t._bmsTries = tries + 1;
          var src = t.getAttribute('src');
          setTimeout(function () { if (src && t.getAttribute('src') === src) t.src = src; }, tries === 0 ? 700 : 2200);
          return;
        }
        failedForGood(e);
      }
      layer._bmsDetect = !!opts.detectNoData;

      // Put an enlarged coarser tile where the real one is missing / has no data, and try the real one again later
      function useFallback(t, coords, original, onFail) {
        t._bmsFb = 'busy';
        coverWithParent(layer, coords, function (data) {
          if (data && t.getAttribute('src') === original) {
            t._bmsFb = 'done';
            t.src = data;
            setTimeout(function () { sharpenLater(t, original); }, 2500);
          } else {
            t._bmsFb = 'failed';
            if (onFail) onFail();
          }
        });
      }
      function sharpenLater(t, original) {
        if (!t.parentNode || String(t.getAttribute('src')).indexOf('data:') !== 0) return;
        loadCorsImage(original, function (img) {
          if (!img) return;
          if (layer._bmsDetect && !layer._bmsNoPixels && looksLikeNoData(img) === true) return;   // still no data there
          if (t.parentNode && String(t.getAttribute('src')).indexOf('data:') === 0) { t._bmsFb = 'sharp'; t.src = original; }
        });
      }

      layer.on('tileerror', function (e) {
        var t = e.tile;
        if (!t) return;
        if (t._bmsFb === 'busy' || t._bmsFb === 'done') return;
        if (opts.tileFallback && e.coords && !t._bmsFb) {
          useFallback(t, e.coords, t.getAttribute('src'), function () { retryOrFail(e); });
          return;
        }
        retryOrFail(e);
      });

      if (opts.detectNoData) {
        layer.on('tileload', function (e) {
          var t = e.tile;
          if (!t || t._bmsChecked || layer._bmsNoPixels || !e.coords) return;
          t._bmsChecked = true;
          var r = looksLikeNoData(t);
          if (r === null) { layer._bmsNoPixels = true; return; }      // cannot read pixels: stop checking
          if (r === true && !t._bmsFb) useFallback(t, e.coords, t.getAttribute('src'));
        });
        layer.on('add', function () { corsProbe(layer); });
      }
    }

    var trayHook = function () {};      // set below; called when full screen starts / ends
    var fsRefreshHook = null;           // set by the Tools control; re-applies the full-screen state

    var baseMaps = {}, overlays = {}, baseRegistry = {}, groupOf = {};
    var GRP_BASE = 'Basemaps';
    var GRP_WB = 'Year-wise comparison: Esri Wayback (release dates), oldest to newest';

    function label(title, purpose) {
      return title + '<span class="bms-purpose">(' + purpose + ')</span>';
    }
    function addBase(title, layer, purpose, group) {
      var key = label(title, purpose);
      baseMaps[key] = layer;
      baseRegistry[title] = layer;
      groupOf[key] = group || GRP_BASE;
      if (layer.setZIndex) layer.setZIndex(1);
    }

    // ---------------- Basemaps ----------------
    var esriImagery = tile(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        maxZoom: WAYBACK_VIEW_MAX_ZOOM, maxNativeZoom: ESRI_SAFE_ZOOM, crossOrigin: true
      }
    );

    var existingBase = null;
    map.eachLayer(function (layer) {
      if (layer instanceof L.TileLayer && !existingBase) {
        var url = layer._url || '';
        if (/https?:\/\/(?:\{s\}\.)?(?:[a-c]\.)?tile\.openstreetmap\.org\//i.test(url)) existingBase = layer;
      }
    });

    var osmLayer = existingBase || L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors', maxZoom: 19
    });
    if (!existingBase) warnOnce(osmLayer, 'OpenStreetMap');
    addBase('OpenStreetMap', osmLayer, 'Roads, villages, place names');
    warnOnce(esriImagery, 'Esri World Imagery', { tileFallback: true, detectNoData: true });
    attachUnderlay(esriImagery);
    addBase('Esri World Imagery', esriImagery, 'Spot mounds, fields, channels');

    var topoLayer = tile(
      'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      { attribution: 'Map data: © OpenStreetMap contributors, SRTM | Style: © OpenTopoMap (CC-BY-SA)', maxZoom: 17 }
    );
    warnOnce(topoLayer, 'OpenTopoMap');
    addBase('OpenTopoMap', topoLayer, 'Contours and terrain form');

    var gibsDate = new Date(Date.now() - GIBS_DAYS_BACK * 86400000).toISOString().slice(0, 10);
    var gibsTrue = tile(
      'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/' + GIBS_LAYER + '/default/' +
        gibsDate + '/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
      { attribution: 'Imagery: NASA GIBS / EOSDIS (NOAA-20 VIIRS, ' + gibsDate + ')', maxZoom: 22, maxNativeZoom: 9 }
    );
    warnOnce(gibsTrue, 'NASA VIIRS true colour');
    addBase('NASA VIIRS true colour', gibsTrue, 'Regional landscape context');

    // ---------------- Layers control ----------------
    // ===============================================================
    // MAP PLATES: the atlas's own list of plates, so a viewer can switch plate (and compare two) in full screen
    // ===============================================================
    var platesCache = null;
    function parentWin() {
      try { return (window.parent && window.parent !== window && window.parent.document) ? window.parent : null; } catch (e) { return null; }
    }
    function getPlates() {
      if (platesCache) return platesCache;
      var list = [], pw = parentWin();
      if (pw) {
        try {                                              // the atlas page keeps them in its PLATES list
          list = JSON.parse(pw.eval('JSON.stringify(PLATES.filter(function (p) { return p.ready; }).map(function (p) {' +
            ' return { n: p.n, slug: p.slug, title: p.title, file: p.file, v: p.v || 1 }; }))')) || [];
        } catch (e) { list = []; }
        if (!list.length) {                                // otherwise read the atlas's own plate links
          try {
            [].forEach.call(pw.document.querySelectorAll('.plate-link'), function (el, i) {
              var slug = el.dataset && el.dataset.slug;
              if (slug) list.push({ n: i + 1, slug: slug, title: el.textContent.replace(/\s+/g, ' ').trim(), file: '', v: 1 });
            });
          } catch (e) {}
        }
      }
      platesCache = list;
      return list;
    }
    var sectionsCache = null;
    function getSections() {
      if (sectionsCache) return sectionsCache;
      var secs = [], pw = parentWin();
      if (pw) {
        try { secs = JSON.parse(pw.eval('JSON.stringify(SECTIONS.map(function (x) { return { title: x.title, from: x.from, to: x.to }; }))')) || []; }
        catch (e) { secs = []; }
      }
      sectionsCache = secs;
      return secs;
    }
    // [{ title, range, plates: [...] }] following the atlas's sections; plates outside every section go last
    function groupedPlates(plates) {
      var secs = getSections(), used = {}, out = [];
      function pad2(n) { return (n < 10 ? '0' : '') + n; }
      secs.forEach(function (sec) {
        var list = plates.filter(function (p) { return p.n >= sec.from && p.n <= sec.to; });
        list.forEach(function (p) { used[p.slug] = true; });
        if (!list.length) return;
        out.push({ title: sec.title, range: list.length === 1 ? 'Plate ' + pad2(list[0].n) : 'Plates ' + pad2(list[0].n) + '\u2013' + pad2(list[list.length - 1].n), plates: list });
      });
      var rest = plates.filter(function (p) { return !used[p.slug]; });
      if (rest.length) out.push({ title: secs.length ? 'Other plates' : 'Plates', range: '', plates: rest });
      return out;
    }
    function plateBySlug(slug) {
      var l = getPlates();
      for (var i = 0; i < l.length; i++) if (l[i].slug === slug) return l[i];
      return null;
    }
    function currentPlateSlug() {
      var pw = parentWin();
      try { if (pw) { var h = pw.location.hash.replace(/^#/, ''); if (h) return h; } } catch (e) {}
      var l = getPlates(), path = window.location.pathname;
      for (var i = 0; i < l.length; i++) if (l[i].file && path.indexOf(l[i].file.split('/').pop().split('?')[0]) !== -1) return l[i].slug;
      return '';
    }
    function plateUrl(p) {
      var pw = parentWin();
      return new URL(p.file + (p.file.indexOf('?') === -1 ? '?v=' + (p.v || 1) : ''), pw ? pw.document.baseURI : document.baseURI).href;
    }
    function goToPlate(p) {
      showNotice('Opening plate ' + p.n + '\u2026', 2500);
      var pw = parentWin();
      if (pw) { try { pw.location.hash = '#' + p.slug; return; } catch (e) {} }   // the atlas page switches the plate itself
      if (p.file) window.location.href = plateUrl(p);
    }
    function buildPlatesSection() {
      var plates = getPlates();
      if (!plates.length) return null;
      var cur = currentPlateSlug();
      var sec = document.createElement('div');
      sec.className = 'bms-plates-sec';
      var head = L.DomUtil.create('div', 'bms-group', sec);
      head.textContent = 'Map plates (' + plates.length + ') \u2014 tap to open';
      groupedPlates(plates).forEach(function (g) {
        var sub = L.DomUtil.create('div', 'bms-plates-sub', sec);
        var t = L.DomUtil.create('span', '', sub);
        t.textContent = g.title;
        if (g.range) { var r = L.DomUtil.create('small', '', sub); r.textContent = g.range; }
        g.plates.forEach(function (p) {
          var b = L.DomUtil.create('button', 'bms-plate-item' + (p.slug === cur ? ' bms-plate-current' : ''), sec);
          b.type = 'button';
          var num = L.DomUtil.create('b', '', b);
          num.textContent = (p.n < 10 ? '0' : '') + p.n;
          var txt = L.DomUtil.create('span', '', b);
          txt.textContent = p.title;
          if (p.slug === cur) b.setAttribute('aria-current', 'true');
          L.DomEvent.on(b, 'click', function (ev) {
            L.DomEvent.stop(ev);
            if (p.slug !== cur) goToPlate(p);
          });
        });
      });
      return sec;
    }
    var platesSection = buildPlatesSection();

    var GroupedLayers = L.Control.Layers.extend({
      initialize: function (b, o, opts, groups) {
        this._groupOf = groups;
        L.Control.Layers.prototype.initialize.call(this, b, o, opts);
      },
      _update: function () {
        this._lastGroup = {};
        var r = L.Control.Layers.prototype._update.call(this);
        if (platesSection && this._baseLayersList) this._baseLayersList.appendChild(platesSection);   // shown in full screen only (CSS)
        return r;
      },
      _addItem: function (obj) {
        var g = this._groupOf[obj.name];
        var k = obj.overlay ? 'o' : 'b';
        if (g && g !== this._lastGroup[k]) {
          this._lastGroup[k] = g;
          var h = L.DomUtil.create('div', 'bms-group', obj.overlay ? this._overlaysList : this._baseLayersList);
          h.textContent = g;
        }
        return L.Control.Layers.prototype._addItem.call(this, obj);
      }
    });
    var layersControl = new GroupedLayers(baseMaps, overlays,
      { position: 'topright', collapsed: true, autoZIndex: false }, groupOf);
    layersControl.addTo(map);

    ['https://wayback.maptiles.arcgis.com', 'https://server.arcgisonline.com'].forEach(preconnect);
    if (RAISE_MAP_MAX_ZOOM && map.options.maxZoom !== undefined && map.options.maxZoom < WAYBACK_VIEW_MAX_ZOOM) {
      try { map.setMaxZoom(WAYBACK_VIEW_MAX_ZOOM); } catch (e) {}
    }

    // ---------------- Esri World Imagery: find its own deepest level ----------------
    var esriCache = {}, esriCheck = 0;

    // true / false = the tile exists or not; null = could not find out
    function esriHasTile(z, center) {
      var pt = map.project(center, z).divideBy(256).floor();
      var left = pt.x - (pt.x % 8), top = pt.y - (pt.y % 8);
      var url = L.Util.template(ESRI_TILEMAP_URL, { z: z, y: top, x: left });
      if (!esriCache[url]) {
        esriCache[url] = fetchWithTimeout(url, {}, 8000)
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
        esriCache[url].catch(function () { delete esriCache[url]; });
      }
      return esriCache[url].then(function (j) {
        if (!j || !j.data) return null;
        var loc = j.location || { left: left, top: top, width: 8 };
        var i = (pt.y - loc.top) * loc.width + (pt.x - loc.left);
        return j.data[i] === 1;
      }).catch(function () { return null; });
    }

    function updateEsriDepth() {
      if (!map.hasLayer(esriImagery)) return;
      if (map.getZoom() < ESRI_SAFE_ZOOM - 1) {                 // far out: no need to ask Esri yet
        esriCheck++;
        return;
      }
      var ticket = ++esriCheck, center = map.getCenter(), levels = [];
      for (var z = ESRI_SAFE_ZOOM + 1; z <= ESRI_TOP_ZOOM; z++) levels.push(z);
      Promise.all(levels.map(function (z) { return esriHasTile(z, center); })).then(function (found) {
        if (ticket !== esriCheck || !map.hasLayer(esriImagery)) return;     // the view has moved on
        var depth = ESRI_SAFE_ZOOM;
        for (var i = 0; i < found.length && found[i] === true; i++) depth = levels[i];
        if (found[0] === null) console.warn('[basemap-switcher] Esri tilemap not readable; using imagery level ' + depth);
        var old = esriImagery.options.maxNativeZoom;
        if (old !== depth) {
          esriImagery.options.maxNativeZoom = depth;
          // reload only if the tiles on screen are actually affected
          if (map.getZoom() > Math.min(old, depth)) esriImagery.redraw();
        }
      });
    }

    esriImagery.on('add', function () { map.on('moveend', updateEsriDepth); setTimeout(updateEsriDepth, 0); });
    esriImagery.on('remove', function () {
      map.off('moveend', updateEsriDepth);
      esriCheck++;
    });
    if (map.hasLayer(esriImagery)) { map.on('moveend', updateEsriDepth); updateEsriDepth(); }

    // ---------------- All basemaps zoom to 22 ----------------
    osmLayer.options.maxZoom = 22;   osmLayer.options.maxNativeZoom = 19;
    topoLayer.options.maxZoom = 22;  topoLayer.options.maxNativeZoom = 17;
    map.setMaxZoom(22);

    // ---------------- Esri Wayback (on demand) ----------------
    function waybackLayer(rel, date) {
      var layer = tile(WAYBACK_TILE_URL.replace('{rel}', rel), {
        attribution: 'Tiles © Esri World Imagery Wayback',
        maxZoom: WAYBACK_VIEW_MAX_ZOOM, maxNativeZoom: WAYBACK_NATIVE_ZOOM, crossOrigin: true
      });
      warnOnce(layer, 'Wayback ' + (date || rel), { tileFallback: true, detectNoData: true });
      attachUnderlay(layer);
      return layer;
    }

    function addWaybackItems(items) {
      var seen = {};
      items = items.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
      items.forEach(function (it) {
        if (seen[it.rel]) return;
        seen[it.rel] = true;
        var title = 'Wayback ' + it.date;
        var key = label(title, 'Spot past land-use change');
        var lyr = waybackLayer(it.rel, it.date);
        baseRegistry[title] = lyr;
        groupOf[key] = GRP_WB;
        if (lyr.setZIndex) lyr.setZIndex(1);
        layersControl.addBaseLayer(lyr, key);
      });
    }

    var waybackPromise = null;
    function loadWayback() {
      if (waybackPromise) return waybackPromise;
      var cached = readWaybackCache();
      if (cached) {
        addWaybackItems(cached);
        waybackPromise = Promise.resolve();
        return waybackPromise;
      }
      if (typeof fetch !== 'function') { waybackPromise = Promise.resolve(); return waybackPromise; }
      waybackPromise = fetchWithTimeout(WAYBACK_CONFIG_URL, {}, 8000)
        .then(function (r) { return r.json(); })
        .then(function (cfg) {
          var chosen = pickWaybackItems(cfg);
          writeWaybackCache(chosen);
          addWaybackItems(chosen);
        })
        .catch(function (err) {
          console.warn('[basemap-switcher] Wayback catalogue not loaded, using one fixed release.', err);
          addWaybackItems([{ rel: '56102', date: '2023-12-07' }]);
        });
      return waybackPromise;
    }

    if (readWaybackCache()) {
      loadWayback();
    } else {
      var ctl = layersControl.getContainer();
      var evs = ['mouseenter', 'touchstart', 'focusin', 'click'];
      var trigger = function () {
        evs.forEach(function (ev) { ctl.removeEventListener(ev, trigger); });
        preconnect('https://server.arcgisonline.com');
        loadWayback();
      };
      evs.forEach(function (ev) { ctl.addEventListener(ev, trigger, { passive: true }); });
    }

    // ===============================================================
    // TOOLS: swipe, measure, elevation profile, analysis
    // ===============================================================
    var container = map.getContainer();

    var panel = L.DomUtil.create('div', 'bms-panel', container);
    panel.style.display = 'none';
    L.DomEvent.disableClickPropagation(panel);
    L.DomEvent.disableScrollPropagation(panel);
    var panelTitle = L.DomUtil.create('div', 'bms-panel-title', panel);
    var panelBody = L.DomUtil.create('div', 'bms-panel-body', panel);
    var panelBtns = L.DomUtil.create('div', 'bms-panel-btns', panel);

    function showPanel(title, html, buttons) {
      panel.style.display = 'block';
      panelTitle.textContent = title;
      panelBody.innerHTML = html;
      panelBtns.innerHTML = '';
      (buttons || []).forEach(function (b) {
        var el = L.DomUtil.create('button', '', panelBtns);
        el.type = 'button';
        el.textContent = b.label;
        el.onclick = b.fn;
      });
    }
    function hidePanel() { panel.style.display = 'none'; }
    function setResult(html) {
      var r = panelBody.querySelector('.bms-res');
      if (!r) { r = document.createElement('div'); r.className = 'bms-res'; panelBody.appendChild(r); }
      r.innerHTML = html;
    }

    var mode = null;
    var drawKind = 'line';
    var pts = [];
    var drawGroup = L.layerGroup().addTo(map);
    var shape = null, bufferShape = null;
    var dblZoomWas = map.doubleClickZoom && map.doubleClickZoom.enabled();
    var swipeState = { on: false, layer: null, div: null, pos: 0.5 };

    var toolButtons = {};
    var toolsToggle = null;
    function setActive(id) {
      Object.keys(toolButtons).forEach(function (k) {
        toolButtons[k].className = (k === id) ? 'bms-on' : '';
      });
      if (toolsToggle) toolsToggle.className = 'bms-tools-toggle' + (id ? ' bms-on' : '');
    }

    function stopMode() {
      mode = null;
      container.style.cursor = '';
      if (dblZoomWas) map.doubleClickZoom.enable();
      setActive(null);
    }

    function clearDrawing() {
      drawGroup.clearLayers();
      if (bufferShape) { map.removeLayer(bufferShape); bufferShape = null; }
      shape = null;
      pts = [];
    }

    function startMode(m) {
      if (mode === m) { stopMode(); hidePanel(); return; }
      if (swipeState.on) stopSwipe();
      if (m !== 'elev') { clearDrawing(); drawKind = m; }
      mode = m;
      container.style.cursor = 'crosshair';
      if (dblZoomWas) map.doubleClickZoom.disable();
      setActive(m);
      if (m === 'elev') {
        showPanel('Elevation', 'Click anywhere on the map to read the ground elevation (approx., open DEM).', [
          { label: 'Close', fn: function () { stopMode(); hidePanel(); } }
        ]);
      } else {
        updateMeasurePanel();
      }
    }

    function pathLength(arr) {
      var d = 0;
      for (var i = 1; i < arr.length; i++) d += map.distance(arr[i - 1], arr[i]);
      return d;
    }

    function ringArea(arr) {
      var R = 6378137, a = 0, n = arr.length;
      for (var i = 0; i < n; i++) {
        var p1 = arr[i], p2 = arr[(i + 1) % n];
        a += (p2.lng - p1.lng) * Math.PI / 180 *
          (2 + Math.sin(p1.lat * Math.PI / 180) + Math.sin(p2.lat * Math.PI / 180));
      }
      return Math.abs(a * R * R / 2);
    }

    function redrawShape() {
      if (shape) { drawGroup.removeLayer(shape); shape = null; }
      var style = { color: '#ff6600', weight: 3, dashArray: '6 4', interactive: false };
      if (drawKind === 'area' && pts.length >= 3) shape = L.polygon(pts, extend(style, { fillOpacity: 0.15 }));
      else if (pts.length >= 2) shape = L.polyline(pts, style);
      if (shape) { shape._bmsOwn = true; drawGroup.addLayer(shape); }
    }

    function updateMeasurePanel() {
      var title = drawKind === 'area' ? 'Measure area' : (drawKind === 'profile' ? 'Elevation profile' : 'Measure distance');
      var info;
      if (drawKind === 'area') {
        info = pts.length < 3 ? 'Click at least 3 points around the area.' :
          'Area: <b>' + fmtArea(ringArea(pts)) + '</b><br>Perimeter: <b>' +
          fmtDist(pathLength(pts.concat([pts[0]]))) + '</b>';
      } else {
        info = pts.length < 2 ? 'Click points along the line.' :
          'Length: <b>' + fmtDist(pathLength(pts)) + '</b> (' + pts.length + ' points)';
        if (drawKind === 'profile' && mode) info += '<br>Press Finish to draw the profile.';
      }
      var btns = [
        { label: 'Undo', fn: function () {
          pts.pop();
          var v = drawGroup.getLayers().filter(function (l) { return l instanceof L.CircleMarker; });
          if (v.length) drawGroup.removeLayer(v[v.length - 1]);
          redrawShape();
          updateMeasurePanel();
        } }
      ];
      if (drawKind === 'profile') btns.push({ label: 'Finish', fn: finishProfile });
      else btns.push({ label: 'Finish', fn: function () { stopMode(); updateMeasurePanel(); } });
      btns.push({ label: 'Clear', fn: function () { clearDrawing(); updateMeasurePanel(); } });
      btns.push({ label: 'Close', fn: function () { stopMode(); clearDrawing(); hidePanel(); } });
      showPanel(title, info + '<div class="bms-res"></div>', btns);
    }

    function finishProfile() {
      if (pts.length < 2) { setResult('Add at least 2 points first.'); return; }
      stopMode();
      var total = pathLength(pts);
      var N = 80, samples = [], segIdx = 1, i;
      var cum = [0];
      for (i = 1; i < pts.length; i++) cum.push(cum[i - 1] + map.distance(pts[i - 1], pts[i]));
      for (i = 0; i < N; i++) {
        var dist = total * i / (N - 1);
        while (segIdx < pts.length - 1 && cum[segIdx] < dist) segIdx++;
        var segLen = cum[segIdx] - cum[segIdx - 1] || 1;
        var t = Math.min(1, Math.max(0, (dist - cum[segIdx - 1]) / segLen));
        var a = pts[segIdx - 1], b = pts[segIdx];
        samples.push({ d: dist, lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
      }
      setResult('Reading elevations...');
      Promise.all(samples.map(function (s) { return getElevation(s.lat, s.lng, 13); })).then(function (el) {
        var vals = el.map(function (v) { return v == null ? NaN : v; });
        var ok = vals.filter(function (v) { return !isNaN(v); });
        if (ok.length < 3) { setResult('Elevation data could not be loaded (offline or blocked).'); return; }
        var min = Math.min.apply(null, ok), max = Math.max.apply(null, ok), gain = 0, loss = 0, prev = null;
        vals.forEach(function (v) {
          if (isNaN(v)) return;
          if (prev !== null) { if (v > prev) gain += v - prev; else loss += prev - v; }
          prev = v;
        });
        setResult(
          '<canvas id="bms-prof" width="270" height="110" style="width:100%;background:#fafafa;border:1px solid #ddd;border-radius:6px"></canvas>' +
          '<br>Min <b>' + Math.round(min) + ' m</b>, max <b>' + Math.round(max) + ' m</b>, ' +
          'gain <b>' + Math.round(gain) + ' m</b>, loss <b>' + Math.round(loss) + ' m</b> over ' + fmtDist(total) +
          '<br><small>Approximate, from open DEM tiles; small gain/loss values are noise.</small>');
        var cv = panelBody.querySelector('#bms-prof');
        if (!cv) return;
        var ctx = cv.getContext('2d'), W = cv.width, H = cv.height, pad = 4;
        var span = (max - min) || 1;
        ctx.beginPath();
        ctx.moveTo(pad, H - pad);
        vals.forEach(function (v, idx) {
          if (isNaN(v)) return;
          ctx.lineTo(pad + (W - 2 * pad) * idx / (N - 1), H - pad - (H - 2 * pad) * (v - min) / span);
        });
        ctx.lineTo(W - pad, H - pad);
        ctx.closePath();
        ctx.fillStyle = 'rgba(46,125,50,.35)';
        ctx.fill();
        ctx.strokeStyle = '#2e7d32';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      });
    }

    function onMapClick(e) {
      if (!mode) return;
      if (mode === 'elev') {
        getElevation(e.latlng.lat, e.latlng.lng, 14).then(function (h) {
          L.popup().setLatLng(e.latlng).setContent(
            h == null ? 'No elevation data here.' :
              'Elevation: <b>' + Math.round(h) + ' m</b><br><small>' +
              e.latlng.lat.toFixed(5) + ', ' + e.latlng.lng.toFixed(5) + ' (approx., open DEM)</small>'
          ).openOn(map);
        });
        return;
      }
      pts.push(e.latlng);
      var v = L.circleMarker(e.latlng, { radius: 4, color: '#ff6600', fillColor: '#fff', fillOpacity: 1, weight: 2, interactive: false });
      v._bmsOwn = true;
      drawGroup.addLayer(v);
      redrawShape();
      updateMeasurePanel();
    }
    map.on('click', onMapClick);

    // ---- swipe (compare two basemaps) ----
    function swipeUpdate() {
      if (swipeState.on && swipeState.frame) {                         // a plate on the right: clip the other plate's page
        var fx = map.getSize().x * swipeState.pos;
        swipeState.frame.style.clipPath = swipeState.frame.style.webkitClipPath = 'inset(0 0 0 ' + fx + 'px)';
        if (swipeState.div) swipeState.div.style.left = fx + 'px';
        return;
      }
      if (!swipeState.on || !swipeState.layer) return;
      var c = swipeState.layer.getContainer && swipeState.layer.getContainer();
      if (!c) return;
      var size = map.getSize();
      var x = size.x * swipeState.pos;
      var nw = map.containerPointToLayerPoint([0, 0]);
      var se = map.containerPointToLayerPoint(size);
      c.style.clip = 'rect(' + [nw.y, se.x, se.y, nw.x + x].join('px,') + 'px)';
      swipeState.div.style.left = x + 'px';
    }

    // ---- the other plate, shown beside this one (its map only, linked pan and zoom) ----
    function clearSwipePlate() {
      var st = swipeState;
      if (st.pollTimer) { clearTimeout(st.pollTimer); st.pollTimer = null; }
      if (st.sync) {
        try { if (st.sync.ro) st.sync.ro.disconnect(); } catch (e) {}
        try { if (st.sync.stopRefine) st.sync.stopRefine(); } catch (e) {}
        try { if (st.sync.forceTimer) clearInterval(st.sync.forceTimer); } catch (e) {}
        try { map.off('move zoom moveend zoomend', st.sync.toB); } catch (e) {}
        try { st.sync.bm.off('move zoom moveend zoomend', st.sync.toA); } catch (e) {}
        st.sync = null;
      }
      if (st.frame && st.frame.parentNode) st.frame.parentNode.removeChild(st.frame);
      st.frame = null;
      if (st.badgeTimer) { clearInterval(st.badgeTimer); st.badgeTimer = null; }
      if (st.badges) { st.badges.forEach(function (b) { if (b.parentNode) b.parentNode.removeChild(b); }); st.badges = null; }
    }

    // Prefer the explicit marker every plate's switcher sets (__BMS_MAP__). Fall back to window.map / full scan.
    function findAnyMap(w) {
      if (!w) return null;
      var best = null, bestArea = -1;
      function consider(v) {
        if (!v) return;
        try {
          var isMap = (w.L && v instanceof w.L.Map) || (typeof L !== 'undefined' && v instanceof L.Map);
          if (!isMap) return;
          var el = v.getContainer && v.getContainer();
          if (!el || !el.getBoundingClientRect) return;
          var r = el.getBoundingClientRect(), a = r.width * r.height;
          if (a > bestArea && a > 80) { bestArea = a; best = v; }
        } catch (e) {}
      }
      // A plate usually declares its map as a top-level `const map` / `let map`. That is NOT a property of window,
      // so w.map cannot see it, but evaluating the name inside the plate's own scripts can.
      try {
        ['map', 'leafletMap', 'theMap', 'mainMap', 'plateMap', 'mapObj', 'lmap'].forEach(function (n) {
          try { consider(w.eval('typeof ' + n + " !== 'undefined' ? " + n + ' : null')); } catch (e) {}
        });
      } catch (e) {}
      // ... and any other name that the plate's own scripts assign a Leaflet map to
      try {
        var re = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:new\s+)?L\.[Mm]ap\b/g;
        [].forEach.call(w.document.scripts, function (sc) {
          var t = sc.textContent || '', m;
          re.lastIndex = 0;
          while ((m = re.exec(t))) { try { consider(w.eval(m[1])); } catch (e) {} }
        });
      } catch (e) {}
      try {
        consider(w.__BMS_MAP__);
        consider(w.map);
        ['leafletMap', 'theMap', 'mainMap', 'plateMap', 'mapObj', 'lmap'].forEach(function (n) {
          try { consider(w[n]); } catch (e) {}
        });
        Object.keys(w).forEach(function (k) { try { consider(w[k]); } catch (e) {} });
      } catch (e) {}
      return best;
    }

    function prepareEmbeddedPlate(fr) {
      var fr0 = fr, tries = 0;
      (function look() {
        if (swipeState.frame !== fr) return;
        var w = null, bm = null;
        try {
          w = fr.contentWindow;
          bm = findAnyMap(w);
        } catch (e) {}
        if (bm) { ready(w, bm); return; }
        if (++tries > 200) {
          showNotice('The other plate did not finish loading (no map found). Open that plate alone once, then try compare again.', 6000);
          return;
        }
        swipeState.pollTimer = setTimeout(look, 150);
      })();

      function ready(w, bm) {
        var d = w.document, cEl = bm.getContainer();
        // Force the other map to fill the iframe with no wrappers shifting it
        try { if (cEl.parentNode !== d.body) d.body.appendChild(cEl); } catch (e) {}
        cEl.classList.add('bms-embed-map');
        var st = d.createElement('style');
        st.textContent = 'html,body{overflow:hidden!important;margin:0!important;padding:0!important}.bms-embed-map{position:fixed!important;top:0!important;left:0!important;right:0!important;bottom:0!important;width:100%!important;height:100%!important;margin:0!important;transform:none!important;z-index:2147483000!important}';
        d.head.appendChild(st);

        // Same zoom range / steps so both sides can share one scale
        try {
          if (map.options.zoomSnap !== undefined) bm.options.zoomSnap = map.options.zoomSnap;
          if (map.options.zoomDelta !== undefined) bm.options.zoomDelta = map.options.zoomDelta;
          var amin = map.getMinZoom(), amax = map.getMaxZoom();
          if (isFinite(amin)) bm.setMinZoom(amin);
          if (isFinite(amax)) bm.setMaxZoom(amax);
        } catch (e) {}
        try { bm.invalidateSize({ animate: false }); } catch (e) {}

        var corr = L.point(0, 0);
        function boxOffset() {
          try { var r = cEl.getBoundingClientRect(); return L.point(r.left, r.top); }
          catch (e) { return L.point(0, 0); }
        }
        function setB(latlng, zoom) {
          try {
            bm.setView(latlng, zoom, { animate: false });
            var cB = bm.getSize().divideBy(2);
            var want = map.getSize().divideBy(2).subtract(boxOffset()).add(corr);
            var dxy = cB.subtract(want);
            if (Math.abs(dxy.x) > 0.5 || Math.abs(dxy.y) > 0.5) bm.panBy(dxy, { animate: false });
          } catch (e) {}
        }
        function middleOfB() {
          try { return bm.containerPointToLatLng(map.getSize().divideBy(2).subtract(boxOffset()).add(corr)); }
          catch (e) { return map.getCenter(); }
        }

        var syncing = false;
        function toB() {
          if (syncing) return;
          syncing = true;
          try {
            map.invalidateSize({ animate: false, pan: false });
            bm.invalidateSize({ animate: false, pan: false });
            var z = map.getZoom();
            setB(map.getCenter(), z);
            // If the right plate cannot accept the exact zoom, pull the LEFT plate to match so both stay identical
            if (Math.abs(bm.getZoom() - z) > 1e-6) {
              map.setView(map.getCenter(), bm.getZoom(), { animate: false });
              setB(map.getCenter(), map.getZoom());
            }
          } catch (e) {}
          syncing = false;
        }
        function toA() {
          if (syncing) return;
          syncing = true;
          try {
            map.invalidateSize({ animate: false, pan: false });
            bm.invalidateSize({ animate: false, pan: false });
            var z = bm.getZoom();
            map.setView(middleOfB(), z, { animate: false });
            if (Math.abs(map.getZoom() - z) > 1e-6) setB(map.getCenter(), map.getZoom());
          } catch (e) {}
          syncing = false;
        }

        // User interaction on the right plate drives the left; plate's own fitBounds is treated as non-user and undone
        var lastUserB = 0;
        ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(function (t) {
          try { d.addEventListener(t, function () { lastUserB = Date.now(); }, true); } catch (e) {}
        });
        try {
          d.addEventListener('pointermove', function (ev) { if (ev.buttons || ev.pointerType === 'touch') lastUserB = Date.now(); }, true);
          d.addEventListener('touchmove', function () { lastUserB = Date.now(); }, true);
        } catch (e) {}
        function onBMove() {
          if (syncing) return;
          if (Date.now() - lastUserB < 1500) toA(); else toB();
        }
        map.on('move zoom moveend zoomend', toB);
        bm.on('move zoom moveend zoomend', onBMove);

        var ro = null;
        try {
          if (w.ResizeObserver || window.ResizeObserver) {
            var RO = window.ResizeObserver || w.ResizeObserver;
            ro = new RO(function () { if (swipeState.frame === fr0) { toB(); swipeUpdate(); } });
            ro.observe(container);
          }
        } catch (e) { ro = null; }

        // FORCE same scale: keep overriding the other plate's own initial fitBounds / setView
        var forceCount = 0;
        var forceTimer = setInterval(function () {
          if (swipeState.frame !== fr0 || !swipeState.sync) {
            clearInterval(forceTimer);
            return;
          }
          forceCount++;
          toB();
          if (forceCount === 1) {
            try { showNotice('Plates locked to the same scale. Zoom or pan either side — the other follows.', 3500); } catch (e) {}
          }
          if (forceCount > 80) {   // ~32 s aggressive, then gentler
            clearInterval(forceTimer);
            forceTimer = setInterval(function () {
              if (swipeState.frame !== fr0 || !swipeState.sync) { clearInterval(forceTimer); return; }
              toB();
            }, 800);
            if (swipeState.sync) swipeState.sync.forceTimer = forceTimer;
          }
        }, 400);

        function median(a) { a = a.slice().sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; }
        function collectTiles(m, LL, ox, oy) {
          var out = {};
          try {
            m.eachLayer(function (l) {
              if (!(l instanceof LL.TileLayer) || l._bmsUnderlay || !l._tiles) return;
              var o = l.options, ts = l.getTileSize();
              if (!ts || ts.x !== 256 || (o.zoomOffset || 0) !== 0 || o.tms) return;
              for (var k in l._tiles) {
                var t = l._tiles[k];
                if (!t || !t.el || !t.coords || t.coords.z !== l._tileZoom || !t.el.complete || !t.el.naturalWidth) continue;
                var r = t.el.getBoundingClientRect();
                if (r.width < 8) continue;
                out[t.coords.z + ':' + t.coords.x + ':' + t.coords.y] = { x: r.left - ox, y: r.top - oy, w: r.width };
              }
            });
          } catch (e) {}
          return out;
        }
        var refineRuns = 0, refineTimer = null, warnedScale = false;
        function refine() {
          if (swipeState.frame !== fr0 || !swipeState.sync) return;
          var cr = container.getBoundingClientRect();
          var ta = collectTiles(map, L, cr.left + container.clientLeft, cr.top + container.clientTop);
          var tb = collectTiles(bm, w.L, 0, 0);
          var dx = [], dy = [], ratio = [];
          Object.keys(ta).forEach(function (k) {
            if (tb[k]) { dx.push(ta[k].x - tb[k].x); dy.push(ta[k].y - tb[k].y); ratio.push(ta[k].w / tb[k].w); }
          });
          if (!dx.length) return;
          var mdx = median(dx), mdy = median(dy), mr = median(ratio);
          if (!warnedScale && Math.abs(mr - 1) > 0.01) {
            warnedScale = true;
            console.warn('[basemap-switcher] compare: plates drawn at different screen scales (x' + mr.toFixed(3) + ')');
          }
          if ((Math.abs(mdx) > 0.4 || Math.abs(mdy) > 0.4) && refineRuns < 8 && Math.abs(mdx) < 3000 && Math.abs(mdy) < 3000) {
            refineRuns++;
            corr = corr.add(L.point(mdx, mdy));
            toB();
            scheduleRefine(500);
          }
        }
        function scheduleRefine(ms) { clearTimeout(refineTimer); refineTimer = setTimeout(refine, ms); }
        map.on('moveend zoomend', function () {
          if (swipeState.frame === fr0) { refineRuns = Math.min(refineRuns, 4); scheduleRefine(450); }
        });

        swipeState.sync = {
          toB: toB,
          toA: onBMove,
          bm: bm,
          ro: ro,
          forceTimer: forceTimer,
          stopRefine: function () { clearTimeout(refineTimer); }
        };
        toB();
        swipeUpdate();
        [300, 700, 1400, 2500, 4000, 7000, 12000].forEach(function (ms) {
          setTimeout(function () { if (swipeState.frame === fr0) { toB(); refine(); } }, ms);
        });
      }
    }

    // ---- names of the maps being compared ----
    // The basemap currently shown on this map ('' = the plate's own map)
    function currentBaseName() {
      var names = Object.keys(baseRegistry);
      for (var i = 0; i < names.length; i++) {
        if (map.hasLayer(baseRegistry[names[i]])) return names[i];
      }
      return '';
    }
    map._bmsBaseName = currentBaseName;      // read by the other plate when two plates are compared

    function setLeftBase(name) {
      var next = baseRegistry[name];
      if (!next) return;
      Object.keys(baseRegistry).forEach(function (n) {
        if (n !== name && map.hasLayer(baseRegistry[n])) map.removeLayer(baseRegistry[n]);
      });
      if (!map.hasLayer(next)) map.addLayer(next);      // the layer control ticks it by itself
      swipeUpdate();
    }

    function syncLeftSelect() {
      var sel = container.querySelector('#bms-sw-left');
      if (sel) sel.value = currentBaseName();
    }

    function updatePlateBadges() {
      var st = swipeState;
      if (!st.badges || !st.frame) return;
      var other = '';
      try {
        var m = st.frame.contentWindow.__BMS_MAP__;
        if (m && m._bmsBaseName) other = m._bmsBaseName() || 'Plate\u2019s own map';
      } catch (e) {}
      var left = st.leftTitle + ' \u00b7 ' + (currentBaseName() || 'Plate\u2019s own map');
      var right = st.rightTitle + (other ? ' \u00b7 ' + other : '');
      if (st.badges[0].textContent !== left) st.badges[0].textContent = left;
      if (st.badges[1].textContent !== right) st.badges[1].textContent = right;
    }

    function swipeSetPlate(slug) {
      var p = plateBySlug(slug);
      if (!p || !p.file) { showNotice('This plate cannot be shown beside another one.', 3500); return; }
      var fr = document.createElement('iframe');
      fr.className = 'bms-swipe-plate';
      fr.title = 'Plate ' + p.n + ': ' + p.title;
      container.appendChild(fr);
      swipeState.frame = fr;
      var cur = plateBySlug(currentPlateSlug());
      var left = document.createElement('div'), right = document.createElement('div');
      left.className = 'bms-plate-badge bms-badge-left';
      right.className = 'bms-plate-badge bms-badge-right';
      swipeState.leftTitle = cur ? 'Plate ' + cur.n + ' — ' + cur.title : 'This plate';
      swipeState.rightTitle = 'Plate ' + p.n + ' — ' + p.title;
      container.appendChild(left);
      container.appendChild(right);
      swipeState.badges = [left, right];
      updatePlateBadges();
      swipeState.badgeTimer = setInterval(updatePlateBadges, 500);
      fr.addEventListener('load', function () { prepareEmbeddedPlate(fr); });
      fr.src = plateUrl(p);
      swipeUpdate();
    }

    function swipeSetLayer(name) {
      if (swipeState.layer) { map.removeLayer(swipeState.layer); swipeState.layer = null; }
      clearSwipePlate();
      if (String(name).indexOf('plate:') === 0) { swipeSetPlate(String(name).slice(6)); return; }
      var src = baseRegistry[name];
      if (!src || !src._url || typeof src.constructor !== 'function') {
        if (src) showNotice('Swipe supports URL tile basemaps only for "' + name + '".', 3500);
        return;
      }
      var clone = new src.constructor(src._url, extend(src.options, { zIndex: 5 }));
      swipeState.layer = clone;
      clone.on('load', swipeUpdate);
      clone.addTo(map);
      swipeUpdate();
    }

    function swipeFillSelect() {
      var leftSel = container.querySelector('#bms-sw-left');
      if (leftSel) {
        leftSel.innerHTML = '';
        [''].concat(Object.keys(baseRegistry)).forEach(function (n) {
          if (!n && currentBaseName()) return;      // "own map" is listed only while it is showing
          var o = document.createElement('option');
          o.value = n; o.textContent = n || 'Plate\u2019s own map';
          leftSel.appendChild(o);
        });
        syncLeftSelect();
      }
      var sel = container.querySelector('#bms-sw');
      if (!sel) return;
      var keep = sel.value;
      sel.innerHTML = '';
      Object.keys(baseRegistry).forEach(function (n) {
        var o = document.createElement('option');
        o.value = n; o.textContent = n;
        sel.appendChild(o);
      });
      var plates = container.classList.contains('bms-fs') ? getPlates() : [];     // plates: in full screen only
      var curSlug = currentPlateSlug();
      var usable = plates.filter(function (p) { return p.file && p.slug !== curSlug; });
      if (usable.length) {
        groupedPlates(usable).forEach(function (g) {
          var grp = document.createElement('optgroup');
          grp.label = 'Map plates \u2014 ' + g.title;
          g.plates.forEach(function (p) {
            var o = document.createElement('option');
            o.value = 'plate:' + p.slug;
            o.textContent = 'Plate ' + p.n + ' \u2014 ' + p.title;
            grp.appendChild(o);
          });
          sel.appendChild(grp);
        });
      }
      sel.value = keep || 'Esri World Imagery';
      if (!sel.value) sel.selectedIndex = 0;
    }

    // One box per side: its own map picker, the drag hint and a Stop button
    function swipeBox(side, title, selectId) {
      var box = L.DomUtil.create('div', 'bms-panel bms-sw-box bms-sw-box-' + side, container);
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      L.DomUtil.create('div', 'bms-panel-title', box).textContent = title;
      L.DomUtil.create('div', 'bms-panel-body', box).innerHTML =
        '<select id="' + selectId + '" aria-label="' + title + '"></select><br><small>Drag the white bar to compare.</small>';
      var stop = L.DomUtil.create('button', '', L.DomUtil.create('div', 'bms-panel-btns', box));
      stop.type = 'button';
      stop.textContent = 'Stop';
      stop.onclick = function () { stopSwipe(); };
      return box;
    }

    function startSwipe() {
      if (swipeState.on) { stopSwipe(); hidePanel(); return; }
      stopMode();
      clearDrawing();
      swipeState.on = true;
      setActive('swipe');

      var div = swipeState.div = L.DomUtil.create('div', 'bms-swipe', container);
      L.DomEvent.disableClickPropagation(div);
      var dragging = false;
      function moveTo(ev) {
        var rect = container.getBoundingClientRect();
        swipeState.pos = Math.min(0.98, Math.max(0.02, (ev.clientX - rect.left) / rect.width));
        swipeUpdate();
      }
      div.addEventListener('pointerdown', function (ev) {
        dragging = true;
        map.dragging.disable();
        try { div.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        ev.preventDefault();
      });
      div.addEventListener('pointermove', function (ev) { if (dragging) moveTo(ev); });
      div.addEventListener('pointerup', function () { dragging = false; map.dragging.enable(); });
      div.addEventListener('pointercancel', function () { dragging = false; map.dragging.enable(); });

      map.on('move zoom resize', swipeUpdate);

      hidePanel();                          // close any other tool's box
      swipeState.boxes = [swipeBox('left', 'Left map', 'bms-sw-left'), swipeBox('right', 'Right map', 'bms-sw')];
      swipeFillSelect();
      var leftSel = container.querySelector('#bms-sw-left');
      leftSel.onchange = function () { setLeftBase(leftSel.value); };
      map.on('layeradd layerremove', syncLeftSelect);
      var sel = container.querySelector('#bms-sw');
      sel.onchange = function () { swipeSetLayer(sel.value); };
      swipeSetLayer(sel.value);
      loadWayback().then(function () { if (swipeState.on) swipeFillSelect(); });
    }

    function stopSwipe() {
      if (!swipeState.on) return;
      swipeState.on = false;
      map.off('move zoom resize', swipeUpdate);
      map.off('layeradd layerremove', syncLeftSelect);
      if (swipeState.layer) { map.removeLayer(swipeState.layer); swipeState.layer = null; }
      clearSwipePlate();
      if (swipeState.div && swipeState.div.parentNode) swipeState.div.parentNode.removeChild(swipeState.div);
      swipeState.div = null;
      (swipeState.boxes || []).forEach(function (b) { if (b.parentNode) b.parentNode.removeChild(b); });
      swipeState.boxes = null;
      map.dragging.enable();
      setActive(null);
    }

    // ---- analysis ----
    function collectLines() {
      var lines = [];
      function flat(a) {
        if (a.length && a[0] && a[0].lat !== undefined) return [a];
        var out = [];
        a.forEach(function (x) { out = out.concat(flat(x)); });
        return out;
      }
      map.eachLayer(function (l) {
        if (!(l instanceof L.Polyline) || l instanceof L.Polygon) return;
        if (l._bmsOwn && !l._bmsLines) return;
        lines = lines.concat(flat(l.getLatLngs()));
      });
      return lines;
    }

    function median(a) {
      var s = a.slice().sort(function (x, y) { return x - y; });
      var m = Math.floor(s.length / 2);
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }

    function nnIndex() {
      var P = collectPoints(map);
      if (P.length < 5) { setResult('Need at least 5 site markers on the map (found ' + P.length + ').'); return; }
      if (P.length > 2500) { setResult('Too many points (' + P.length + '). Filter the plate to 2,500 or fewer sites first.'); return; }
      setResult('Calculating...');
      loadTurf().then(function (turf) {
        var fc = turf.featureCollection(P.map(function (p) { return turf.point([p.lng, p.lat]); }));
        var hull = turf.convex(fc);
        if (!hull) { setResult('Points do not form an area (all in a line).'); return; }
        var A = turf.area(hull);
        var lat0 = P.reduce(function (s, p) { return s + p.lat; }, 0) / P.length;
        var kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
        var xs = P.map(function (p) { return p.lng * kx; }), ys = P.map(function (p) { return p.lat * ky; });
        var n = P.length, sum = 0, i, j;
        for (i = 0; i < n; i++) {
          var best = Infinity;
          for (j = 0; j < n; j++) {
            if (i === j) continue;
            var dx = xs[i] - xs[j], dy = ys[i] - ys[j], d2 = dx * dx + dy * dy;
            if (d2 < best) best = d2;
          }
          sum += Math.sqrt(best);
        }
        var dObs = sum / n;
        var dExp = 0.5 / Math.sqrt(n / A);
        var R = dObs / dExp;
        var z = (dObs - dExp) / (0.26136 / Math.sqrt(n * n / A));
        var verdict = Math.abs(z) < 1.96 ? 'not significantly different from random' :
          (R < 1 ? 'significantly CLUSTERED' : 'significantly DISPERSED');
        setResult('<b>Nearest-neighbour index (Clark-Evans)</b><br>Sites: ' + n +
          '<br>Mean nearest-neighbour distance: ' + fmtDist(dObs) +
          '<br>Expected if random: ' + fmtDist(dExp) +
          '<br>R = <b>' + R.toFixed(2) + '</b>, z = ' + z.toFixed(2) + '<br>Pattern: <b>' + verdict + '</b> (95%)' +
          '<br><small>Area = convex hull of the sites. R&lt;1 clustered, R&asymp;1 random, R&gt;1 dispersed.</small>');
      }).catch(function () { setResult('Could not load the analysis library (offline?).'); });
    }

    function distanceToLines() {
      var P = collectPoints(map), lines = collectLines();
      if (!P.length) { setResult('No site markers on the map.'); return; }
      if (!lines.length) { setResult('No line layers found. Switch on a river/line layer in the plate (or the local Rivers layer) first.'); return; }
      setResult('Calculating...');
      var lat0 = P.reduce(function (s, p) { return s + p.lat; }, 0) / P.length;
      var kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
      var segs = [], nv = 0;
      lines.forEach(function (ln) {
        for (var i = 1; i < ln.length; i++) {
          segs.push([ln[i - 1].lng * kx, ln[i - 1].lat * ky, ln[i].lng * kx, ln[i].lat * ky]);
        }
        nv += ln.length;
      });
      var dists = [], idx = 0;
      function step() {
        var end = Math.min(P.length, idx + 40);
        for (; idx < end; idx++) {
          var px = P[idx].lng * kx, py = P[idx].lat * ky, best = Infinity;
          for (var s = 0; s < segs.length; s++) {
            var sg = segs[s], vx = sg[2] - sg[0], vy = sg[3] - sg[1];
            var len2 = vx * vx + vy * vy;
            var t = len2 ? ((px - sg[0]) * vx + (py - sg[1]) * vy) / len2 : 0;
            t = t < 0 ? 0 : (t > 1 ? 1 : t);
            var dx = px - (sg[0] + t * vx), dy = py - (sg[1] + t * vy), d2 = dx * dx + dy * dy;
            if (d2 < best) best = d2;
          }
          dists.push(Math.sqrt(best));
        }
        if (idx < P.length) { setResult('Calculating... ' + idx + ' / ' + P.length); setTimeout(step, 0); return; }
        var mean = dists.reduce(function (a, b) { return a + b; }, 0) / dists.length;
        var within = function (m) { return Math.round(100 * dists.filter(function (d) { return d <= m; }).length / dists.length); };
        setResult('<b>Distance from sites to nearest line</b><br>Sites: ' + dists.length +
          ' | line layers: ' + lines.length + ' (' + nv + ' vertices)' +
          '<br>Mean <b>' + fmtDist(mean) + '</b>, median <b>' + fmtDist(median(dists)) + '</b>' +
          '<br>Min ' + fmtDist(Math.min.apply(null, dists)) + ', max ' + fmtDist(Math.max.apply(null, dists)) +
          '<br>Within 500 m: ' + within(500) + '%, 1 km: ' + within(1000) + '%, 2 km: ' + within(2000) + '%');
      }
      step();
    }

    function bufferCount() {
      var inp = panelBody.querySelector('#bms-km');
      var km = inp ? parseFloat(inp.value) : 2;
      if (!(km > 0)) { setResult('Enter a distance above 0.'); return; }
      if (pts.length < 2) { setResult('Draw a line first (use Line or Profile, then Finish) and open Analyze again.'); return; }
      var P = collectPoints(map);
      setResult('Calculating...');
      loadTurf().then(function (turf) {
        var line = turf.lineString(pts.map(function (p) { return [p.lng, p.lat]; }));
        var buf = turf.buffer(line, km, { units: 'kilometers' });
        if (bufferShape) map.removeLayer(bufferShape);
        bufferShape = L.geoJSON(buf, { style: { color: '#0277bd', weight: 1.5, fillOpacity: 0.12 }, interactive: false }).addTo(map);
        bufferShape.eachLayer(function (l) { l._bmsOwn = true; });
        var inside = 0;
        P.forEach(function (p) {
          if (turf.booleanPointInPolygon(turf.point([p.lng, p.lat]), buf)) inside++;
        });
        setResult('<b>Buffer ' + km + ' km around the drawn line</b><br>Area: ' + fmtArea(turf.area(buf)) +
          '<br>Sites inside: <b>' + inside + '</b> of ' + P.length +
          (P.length ? ' (' + Math.round(100 * inside / P.length) + '%)' : ''));
      }).catch(function () { setResult('Could not load the analysis library (offline?).'); });
    }

    function openAnalysis() {
      if (swipeState.on) stopSwipe();
      stopMode();
      var n = collectPoints(map).length;
      showPanel('Spatial analysis',
        'Works on the <b>' + n + '</b> site markers the plate currently shows (apply the plate filters first).<br>' +
        'Buffer distance: <input id="bms-km" type="number" min="0.1" step="0.5" value="2" style="width:56px"> km' +
        '<div class="bms-res"></div>',
        [
          { label: 'Nearest-neighbour', fn: nnIndex },
          { label: 'Distance to lines', fn: distanceToLines },
          { label: 'Buffer + count', fn: bufferCount },
          { label: 'Close', fn: function () { hidePanel(); } }
        ]);
    }

    var Tools = L.Control.extend({
      options: { position: 'topright' },
      onAdd: function () {
        var c = L.DomUtil.create('div', 'leaflet-bar bms-tools');
        L.DomEvent.disableClickPropagation(c);

        var toggle = toolsToggle = L.DomUtil.create('button', 'bms-tools-toggle', c);
        toggle.type = 'button';
        toggle.title = 'Tools: measure, elevation, compare, full screen, zoom speed, download';
        toggle.setAttribute('aria-label', 'Tools');
        toggle.setAttribute('aria-expanded', 'false');
        toggle.innerHTML =
          '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" ' +
          'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M3 17 17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/></svg>';

        var menu = L.DomUtil.create('div', 'bms-tools-menu', c);
        function closeMenu() {
          menu.className = 'bms-tools-menu';
          toggle.setAttribute('aria-expanded', 'false');
        }
        function fitMenu() {
          var room = container.getBoundingClientRect().bottom - c.getBoundingClientRect().top - 12;
          menu.style.maxHeight = Math.max(110, Math.floor(room)) + 'px';
        }
        toggle.onclick = function () {
          var open = menu.className.indexOf('bms-open') === -1;
          menu.className = 'bms-tools-menu' + (open ? ' bms-open' : '');
          toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (open) { fitMenu(); menu.scrollTop = 0; }
        };
        map.on('click movestart', closeMenu);
        document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closeMenu(); });

        [
          ['line', 'Distance', function () { startMode('line'); }, 'Measure distance along a line',
            icon('<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M6.6 16.4 17.4 7.6"/>')],
          ['area', 'Area', function () { startMode('area'); }, 'Measure area and perimeter of a polygon',
            icon('<path d="M4 8l7-4 9 5-2 10-11 1z" fill="currentColor" fill-opacity=".18"/>')],
          ['elev', 'Elevation', function () { startMode('elev'); }, 'Click the map to read ground elevation',
            icon('<path d="M3 20l6-11 4 7 3-4 5 8z" fill="currentColor" fill-opacity=".18"/>')],
          ['profile', 'Profile', function () { startMode('profile'); }, 'Draw a line and get its elevation profile',
            icon('<path d="M3 20h18"/><path d="M4 16l4-5 4 3 4-7 4 4"/>')],
          ['swipe', 'Swipe', startSwipe, 'Compare two imagery layers side by side',
            icon('<path d="M12 3v18"/><path d="M8 8l-4 4 4 4"/><path d="M16 8l4 4-4 4"/>')]
        ].forEach(function (t) {
          var b = L.DomUtil.create('button', '', menu);
          b.type = 'button';
          b.innerHTML = t[4] + '<span>' + t[1] + '</span>';
          b.title = t[3];
          b.onclick = function () { closeMenu(); t[2](); };
          toolButtons[t[0]] = b;
        });

        // ---- full screen: the whole plate (map + its own layers panel and sliders) ----
        var ICON_FS_ON = icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>');
        var ICON_FS_OFF = icon('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>');
        var fsBtn = L.DomUtil.create('button', '', menu);
        fsBtn.type = 'button';
        var pseudoMode = null;                    // null | 'frame' | 'container'
        var savedFrameStyle = null, savedBodyOverflow = '', savedParentOverflow = '';

        function frameEl() { try { return window.frameElement || null; } catch (e) { return null; } }
        function parentDoc() { var fe = frameEl(); try { return fe ? fe.ownerDocument : null; } catch (e) { return null; } }
        function fsOf(d) { return d ? (d.fullscreenElement || d.webkitFullscreenElement || null) : null; }
        function isFs() {
          var fe = frameEl();
          return !!pseudoMode || fsOf(document) === document.documentElement || !!(fe && fsOf(parentDoc()) === fe);
        }
        function fsRefresh() {
          trayHook(isFs());
          if (isFs()) L.DomUtil.addClass(container, 'bms-fs'); else L.DomUtil.removeClass(container, 'bms-fs');
          if (!isFs() && swipeState.on && swipeState.frame) {            // plates are compared in full screen only: close it cleanly
            stopSwipe();
            hidePanel();
            showNotice('Plate comparison closed. It is available in full screen.', 4000);
          } else if (swipeState.on) swipeFillSelect();
          fsBtn.innerHTML = (isFs() ? ICON_FS_OFF : ICON_FS_ON) + '<span>' + (isFs() ? 'Exit full screen' : 'Full screen') + '</span>';
          fsBtn.title = isFs() ? 'Return to the normal page view (Esc)' : 'Full screen: the map together with its layers panel';
          setTimeout(function () { map.invalidateSize(); }, 150);
          setTimeout(function () { map.invalidateSize(); }, 600);
        }

        // Fallback when the browser refuses real fullscreen (e.g. iPhone Safari): fill the browser window.
        function pseudoOn() {
          var fe = frameEl();
          if (fe) {                               // the plate sits in the atlas iframe: stretch the whole iframe
            pseudoMode = 'frame';
            savedFrameStyle = fe.getAttribute('style');
            fe.style.cssText = (savedFrameStyle || '') + ';position:fixed!important;top:0!important;left:0!important;' +
              'width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;' +
              'flex:none!important;z-index:2147483000!important;border:0!important;background:#fff!important;';
            try { savedParentOverflow = fe.ownerDocument.body.style.overflow; fe.ownerDocument.body.style.overflow = 'hidden'; } catch (e) {}
          } else {                                // plate opened on its own: stretch just the map
            pseudoMode = 'container';
            savedBodyOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
            L.DomUtil.addClass(container, 'bms-pseudo-fs');
          }
          fsRefresh();
        }
        function pseudoOff() {
          var fe = frameEl();
          if (pseudoMode === 'frame' && fe) {
            if (savedFrameStyle === null) fe.removeAttribute('style'); else fe.setAttribute('style', savedFrameStyle);
            try { fe.ownerDocument.body.style.overflow = savedParentOverflow; } catch (e) {}
          } else {
            document.body.style.overflow = savedBodyOverflow;
            L.DomUtil.removeClass(container, 'bms-pseudo-fs');
          }
          pseudoMode = null;
          fsRefresh();
        }

        function tryRequest(el) {
          var req = el.requestFullscreen || el.webkitRequestFullscreen;
          if (!req) return Promise.reject(new Error('no fullscreen api'));
          try {
            var r = req.call(el);
            return (r && r.then) ? r : Promise.resolve();
          } catch (e) { return Promise.reject(e); }
        }
        function enterFs() {
          // 1) the atlas iframe holding this plate; 2) the plate page itself; 3) fill the window
          // the iframe itself first (it stays in full screen when another plate is opened), then the plate page
          var fe0 = frameEl();
          (fe0 ? tryRequest(fe0) : Promise.reject(new Error('no frame'))).catch(function () {
            return tryRequest(document.documentElement);
          }).catch(function () {
            pseudoOn();
          }).then(function () {
            setTimeout(function () { if (!isFs()) pseudoOn(); }, 500);
          });
        }
        function exitFs() {
          if (pseudoMode) { pseudoOff(); return; }
          var ex;
          if (fsOf(document)) { ex = document.exitFullscreen || document.webkitExitFullscreen; if (ex) ex.call(document); return; }
          var pd = parentDoc();
          if (pd && fsOf(pd)) { ex = pd.exitFullscreen || pd.webkitExitFullscreen; if (ex) ex.call(pd); }
        }
        fsBtn.onclick = function () { closeMenu(); if (isFs()) exitFs(); else enterFs(); };
        document.addEventListener('fullscreenchange', fsRefresh);
        document.addEventListener('webkitfullscreenchange', fsRefresh);
        document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && pseudoMode) pseudoOff(); });
        try {
          var pdoc = parentDoc();
          if (pdoc) {
            pdoc.addEventListener('fullscreenchange', fsRefresh);
            pdoc.addEventListener('webkitfullscreenchange', fsRefresh);
            pdoc.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && pseudoMode) pseudoOff(); });
          }
        } catch (e) {}
        fsRefreshHook = fsRefresh;
        fsRefresh();

        // ---- zoom speed: fixed, predictable steps for the mouse wheel / trackpad ----
        // Slow / Medium: one wheel click = exactly one zoom level, and at most one step per "interval".
        // A fast spin or a long trackpad swipe can no longer pile up into several levels.
        // Fast: Leaflet's own wheel zoom, untouched.
        var ZOOM_PRESETS = [
          { name: 'Slow', threshold: 90, interval: 450 },
          { name: 'Medium', threshold: 60, interval: 250 },
          { name: 'Fast', native: true }
        ];
        var zoomIdx = 2;      // Fast
        var wheelAcc = 0, wheelSign = 0, wheelLastEvent = 0, wheelLastStep = 0;
        try {
          var savedZoom = parseInt(window.localStorage.getItem('bms-zoom-speed-v2'), 10);
          if (savedZoom >= 0 && savedZoom < ZOOM_PRESETS.length) zoomIdx = savedZoom;
        } catch (e) {}
        var zoomBtn = L.DomUtil.create('button', '', menu);
        zoomBtn.type = 'button';
        // Build the label once and only change its text: replacing the button's children during the click
        // would make Leaflet treat the click as a map click and close the menu.
        zoomBtn.innerHTML = icon('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M11 8v6M8 11h6"/>') + '<span></span>';
        var zoomLabel = zoomBtn.lastChild;
        function applyZoomPreset() {
          var z = ZOOM_PRESETS[zoomIdx];
          zoomLabel.textContent = 'Zoom speed: ' + z.name;
          zoomBtn.title = 'How the mouse wheel / trackpad zooms (click to change): Slow = one level at a time';
          try { window.localStorage.setItem('bms-zoom-speed-v2', String(zoomIdx)); } catch (e) {}
        }
        container.addEventListener('wheel', function (ev) {
          var z = ZOOM_PRESETS[zoomIdx];
          if (z.native) return;                                                     // Fast: leave it to Leaflet
          if (!(map.scrollWheelZoom && map.scrollWheelZoom.enabled())) return;      // the plate turned wheel zoom off
          if (ev.target && ev.target.closest &&
              ev.target.closest('.leaflet-control, .bms-panel, .bms-tools-menu, .bms-exp-status')) return;   // scrolling a panel, not zooming
          ev.preventDefault();
          ev.stopImmediatePropagation();                                            // Leaflet never sees it
          var d = ev.deltaMode === 0 ? ev.deltaY : ev.deltaY * 40;                  // lines/pages -> pixels
          if (!d) return;
          d = Math.max(-150, Math.min(150, d));                                     // one huge event cannot count as many
          var now = Date.now();
          var sign = d < 0 ? 1 : -1;                                                // wheel up = zoom in
          if (sign !== wheelSign || now - wheelLastEvent > 250) wheelAcc = 0;       // new gesture or direction change
          wheelSign = sign;
          wheelLastEvent = now;
          wheelAcc += Math.abs(d);
          if (wheelAcc < z.threshold) return;                                       // trackpad: wait for a full step's worth
          if (now - wheelLastStep < z.interval) { wheelAcc = 0; return; }           // too soon after the last step
          wheelAcc = 0;
          wheelLastStep = now;
          var next = map.getZoom() + sign * (map.options.zoomDelta || 1);
          if (map.options.scrollWheelZoom === 'center') map.setZoom(next);
          else map.setZoomAround(map.mouseEventToContainerPoint(ev), next);
        }, { capture: true, passive: false });
        zoomBtn.onclick = function () {
          zoomIdx = (zoomIdx + 1) % ZOOM_PRESETS.length;
          applyZoomPreset();
          showNotice('Zoom speed: ' + ZOOM_PRESETS[zoomIdx].name, 1800);
        };
        applyZoomPreset();

        // ---- download the map as PNG / PDF (uses map-export.js) with a title + date strip ----
        function exportTitle() { return document.title || 'Vaigai Valley Map Plate'; }
        function exportFileName() { return exportTitle().replace(/[^\w\-]+/g, '_').replace(/_+/g, '_').slice(0, 80); }
        function currentBasemapName() {
          var found = '';
          Object.keys(baseRegistry).forEach(function (k) { if (!found && map.hasLayer(baseRegistry[k])) found = k; });
          return found;
        }

        function addTitleStrip(mapCanvas) {
          var cssW = container.getBoundingClientRect().width || mapCanvas.width;
          var k = mapCanvas.width / cssW;                      // device-pixel scale of the capture
          var stripH = Math.round(58 * k);
          var out = document.createElement('canvas');
          out.width = mapCanvas.width;
          out.height = mapCanvas.height + stripH;
          var ctx = out.getContext('2d');
          var pad = Math.round(18 * k);
          var rule = Math.max(2, Math.round(3 * k));

          ctx.fillStyle = '#0f2740';
          ctx.fillRect(0, 0, out.width, stripH);
          ctx.fillStyle = '#c99b53';
          ctx.fillRect(0, stripH - rule, out.width, rule);
          ctx.textBaseline = 'middle';

          // date, right-aligned
          var date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
          ctx.textAlign = 'right';
          ctx.fillStyle = '#e8d3a8';
          ctx.font = Math.round(14 * k) + 'px Arial, Helvetica, sans-serif';
          ctx.fillText(date, out.width - pad, stripH * 0.45);
          var dateW = ctx.measureText(date).width;

          // title, left-aligned (shortened if too long)
          var title = exportTitle();
          ctx.textAlign = 'left';
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold ' + Math.round(20 * k) + 'px Arial, Helvetica, sans-serif';
          var maxW = out.width - pad * 3 - dateW;
          while (title.length > 4 && ctx.measureText(title).width > maxW) title = title.slice(0, -2);
          if (title !== exportTitle()) title = title.replace(/\s+$/, '') + '…';
          ctx.fillText(title, pad, stripH * 0.40);

          // basemap name under the title
          var base = currentBasemapName();
          if (base) {
            ctx.fillStyle = '#9fb7c9';
            ctx.font = Math.round(12 * k) + 'px Arial, Helvetica, sans-serif';
            ctx.fillText('Basemap: ' + base, pad, stripH * 0.74);
          }

          ctx.drawImage(mapCanvas, 0, stripH);
          return out;
        }

        function triggerDownload(href, name) {
          var a = document.createElement('a');
          a.download = name;
          a.href = href;
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        }

        function saveCanvasPng(canvas) {
          return new Promise(function (resolve, reject) {
            var name = exportFileName() + '_map.png';
            if (!canvas.toBlob) {
              try { triggerDownload(canvas.toDataURL('image/png'), name); resolve(); } catch (e) { reject(e); }
              return;
            }
            canvas.toBlob(function (blob) {
              if (!blob) { reject(new Error('the image is too large for this browser to save')); return; }
              var url = URL.createObjectURL(blob);
              triggerDownload(url, name);
              setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
              resolve();
            }, 'image/png');
          });
        }

        function saveCanvasPdf(canvas) {
          return loadScript(JSPDF_URL).then(function () {
            var jsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
            if (!jsPDF) throw new Error('jsPDF not available');
            var pdf = new jsPDF({ orientation: canvas.width >= canvas.height ? 'landscape' : 'portrait', unit: 'mm', format: 'a3' });
            var pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight(), m = 8;
            var r = Math.min((pw - 2 * m) / canvas.width, (ph - 2 * m) / canvas.height);
            var w = canvas.width * r, h = canvas.height * r;
            var png = canvas.toDataURL('image/png');                       // lossless: no JPEG softening
            if (!png || png.length < 200) throw new Error('the image is too large for this browser to put in a PDF');
            pdf.addImage(png, 'PNG', (pw - w) / 2, (ph - h) / 2, w, h, undefined, 'FAST');
            pdf.save(exportFileName() + '_map.pdf');
          });
        }

        // Find map-export.js if the page has not loaded it yet
        function exportCandidates() {
          var list = [];
          if (MAP_EXPORT_URL) list.push(MAP_EXPORT_URL);
          if (SELF_SRC) list.push(SELF_SRC.replace(/[^\/?#]*([?#].*)?$/, 'map-export.js'));
          list.push('map-export.js', '../map-export.js', 'js/map-export.js', '../js/map-export.js');
          return list.filter(function (u, i) { return u && list.indexOf(u) === i; });
        }

        function ensureExporter() {
          if (window.VaigaiMapExport && window.VaigaiMapExport.capture) return Promise.resolve(window.VaigaiMapExport);
          // The menu is the export UI here: keep map-export.js from adding its own sidebar buttons
          if (window.__VAIGAI_MAP_EXPORT_NO_UI__ === undefined) window.__VAIGAI_MAP_EXPORT_NO_UI__ = true;
          var urls = exportCandidates();
          var chain = Promise.reject(new Error('start'));
          urls.forEach(function (u) {
            chain = chain.catch(function () {
              if (window.VaigaiMapExport && window.VaigaiMapExport.capture) return;
              return loadScript(u);
            });
          });
          return chain.then(function () {
            if (!(window.VaigaiMapExport && window.VaigaiMapExport.capture)) throw new Error('map-export.js loaded but did not start');
            return window.VaigaiMapExport;
          }, function () {
            var e = new Error('map-export.js was not found');
            e.code = 'noexport';
            throw e;
          });
        }

        // ---- sharper exports: fetch the map tiles at double detail while the image is captured ----
        // (the same idea as Leaflet's "retina" tiles: half-size tiles, one zoom level deeper). Original
        // settings are restored right after the capture.
        function refreshTileLayer(layer) {
          if (layer._removeAllTiles) layer._removeAllTiles();
          if (layer._resetView) layer._resetView(); else if (layer.redraw) layer.redraw();
        }
        function boostTileDetail() {
          var changed = [];
          if (!SHARP_EXPORT) return changed;
          map.eachLayer(function (layer) {
            try {
              if (!(layer instanceof L.TileLayer) || layer._bmsUnderlay) return;
              var o = layer.options;
              var isWms = !!(L.TileLayer.WMS && layer instanceof L.TileLayer.WMS);
              var stock = layer.getTileUrl === L.TileLayer.prototype.getTileUrl ||
                (isWms && layer.getTileUrl === L.TileLayer.WMS.prototype.getTileUrl);
              if (!stock || o.zoomReverse) return;                       // custom tile logic: leave alone
              if (o.detectRetina && L.Browser.retina) return;            // already double detail
              var ts = o.tileSize;
              var half = (typeof ts === 'number') ? Math.floor(ts / 2) : (ts && ts.divideBy ? ts.divideBy(2).floor() : null);
              if (!half) return;
              var offset = o.zoomOffset || 0;
              if (!isWms) {
                var urlZoom = (layer._tileZoom != null ? layer._tileZoom : Math.round(map.getZoom())) + offset;
                var providerMax = (o.maxNativeZoom != null ? o.maxNativeZoom : o.maxZoom);
                var limit = Math.min(SHARP_MAX_URL_ZOOM, providerMax == null ? SHARP_MAX_URL_ZOOM : providerMax + offset);
                if (urlZoom + 1 > limit) return;                         // no deeper tiles available / needed
              }
              var saved = { layer: layer, tileSize: o.tileSize, zoomOffset: o.zoomOffset, maxNativeZoom: o.maxNativeZoom, wms: isWms };
              o.tileSize = half;
              if (!isWms) {
                o.zoomOffset = offset + 1;
                if (o.maxNativeZoom != null) o.maxNativeZoom = o.maxNativeZoom - 1;
              }
              refreshTileLayer(layer);
              changed.push(saved);
            } catch (e) { console.warn('[basemap-switcher] could not raise tile detail for a layer:', e); }
          });
          return changed;
        }
        function restoreTileDetail(changed) {
          (changed || []).forEach(function (c) {
            try {
              var o = c.layer.options;
              o.tileSize = c.tileSize;
              if (!c.wms) { o.zoomOffset = c.zoomOffset; o.maxNativeZoom = c.maxNativeZoom; }
              if (c.layer._map) refreshTileLayer(c.layer);
            } catch (e) {}
          });
        }
        function waitTilesLoaded(timeoutMs) {
          return new Promise(function (resolve) {
            var start = Date.now();
            (function check() {
              // only tiles still downloading count; a tile that failed (no data there) is finished, so do not wait for it
              var pending = 0, imgs = container.querySelectorAll('img.leaflet-tile');
              for (var k = 0; k < imgs.length; k++) if (!imgs[k].complete) pending++;
              var age = Date.now() - start;
              if (!pending && age > 350) return resolve(true);
              if (age > timeoutMs) return resolve(false);
              setTimeout(check, 150);
            })();
          });
        }

        // Status message that stays visible during the capture (it sits on the page, outside the captured map)
        var statusEl = null, statusTimer = null;
        function exportStatus(msg, kindClass, hideAfterMs) {
          clearTimeout(statusTimer);
          if (!statusEl) {
            statusEl = document.createElement('div');
            statusEl.setAttribute('role', 'status');
            document.body.appendChild(statusEl);
          }
          statusEl.className = 'bms-exp-status' + (kindClass ? ' ' + kindClass : '');
          statusEl.innerHTML = '';
          var span = document.createElement('span');
          span.textContent = msg;
          statusEl.appendChild(span);
          statusEl.style.display = 'flex';
          if (hideAfterMs) {
            statusTimer = setTimeout(function () { statusEl.style.display = 'none'; }, hideAfterMs);
          } else if (kindClass === 'bms-err') {
            var close = document.createElement('button');
            close.type = 'button';
            close.textContent = 'Close';
            close.onclick = function () { statusEl.style.display = 'none'; };
            statusEl.appendChild(close);
          }
        }

        // The atlas page (index.html) has its own header "Export map" menu: use it as a fallback
        function atlasExport(kind) {
          try {
            var pd = parentDoc();
            var btn = pd && pd.querySelector('#export-menu button[data-export="' + kind + '"]');
            if (btn) { btn.click(); return true; }
          } catch (e) {}
          return false;
        }

        var exporting = false;
        function runExport(kind) {
          if (exporting) return;
          exporting = true;
          var settled = false;
          var boosted = [];
          var fileLabel = exportFileName() + '_map.' + kind;

          function putTilesBack() { restoreTileDetail(boosted); boosted = []; }
          function finish() {
            settled = true;
            clearTimeout(timer);
            exporting = false;
            L.DomUtil.removeClass(container, 'bms-capturing');
            putTilesBack();
          }
          function fail(err) {
            if (settled) return;
            finish();
            console.error('[basemap-switcher] export failed:', err);
            var why = (err && err.message) ? err.message : String(err);
            if (err && err.code === 'noexport') {
              exportStatus('Download needs map-export.js, which could not be found. Put it in the same folder as ' +
                'basemap-switcher.js, or set MAP_EXPORT_URL at the top of that file.', 'bms-err');
              return;
            }
            if (atlasExport(kind)) {
              exportStatus('The map download hit a problem (' + why + '), so the atlas\u2019s own Export map was used instead. ' +
                'That file has no title strip.', 'bms-ok', 12000);
              return;
            }
            exportStatus('Could not download the map: ' + why + '. A basemap that blocks cross-origin capture can cause this; ' +
              'try another basemap.', 'bms-err');
          }

          var timer = setTimeout(function () {
            fail(new Error('the capture did not finish within ' + Math.round(EXPORT_TIMEOUT_MS / 1000) + ' seconds'));
          }, EXPORT_TIMEOUT_MS);

          exportStatus('Preparing the map image\u2026 this can take 10\u201320 seconds on large plates.', '');
          ensureExporter().then(function (api) {
            if (settled) return null;
            boosted = boostTileDetail();
            var ready = Promise.resolve(true);
            if (boosted.length) {
              exportStatus('Loading the map at higher detail\u2026', '');
              ready = waitTilesLoaded(25000).then(function (ok) {
                if (ok) return true;
                putTilesBack();                                     // could not load in time: use the normal detail
                return waitTilesLoaded(10000);
              });
            }
            return ready.then(function () {
              if (settled) return null;
              exportStatus('Capturing the map\u2026', '');
              L.DomUtil.addClass(container, 'bms-capturing');
              return api.capture();
            });
          }).then(function (cv) {
            L.DomUtil.removeClass(container, 'bms-capturing');
            putTilesBack();
            return cv;
          }, function (err) {
            L.DomUtil.removeClass(container, 'bms-capturing');
            putTilesBack();
            throw err;
          }).then(function (cv) {
            if (settled || !cv) return;
            exportStatus('Building the ' + kind.toUpperCase() + '\u2026', '');
            var out = addTitleStrip(cv);
            return (kind === 'png') ? saveCanvasPng(out) : saveCanvasPdf(out);
          }).then(function () {
            if (settled) return;
            finish();
            exportStatus('Download started: ' + fileLabel + '. It is saved in your browser\u2019s Downloads folder.' +
              (isFs() ? ' (The browser hides its download bar in full screen; press Esc to see it.)' : ''), 'bms-ok', 9000);
          }).catch(fail);
        }

        var dlPng = L.DomUtil.create('button', 'bms-first-dl', menu);
        dlPng.type = 'button';
        dlPng.title = 'Download the map as a PNG image, with a title and date strip';
        dlPng.innerHTML = icon('<path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/>') + '<span>Download PNG</span>';
        dlPng.onclick = function () { closeMenu(); runExport('png'); };

        var dlPdf = L.DomUtil.create('button', '', menu);
        dlPdf.type = 'button';
        dlPdf.title = 'Download the map as an A3 PDF, with a title and date strip';
        dlPdf.innerHTML = icon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>') + '<span>Download PDF</span>';
        dlPdf.onclick = function () { closeMenu(); runExport('pdf'); };

        return c;
      }
    });
    new Tools().addTo(map);

    // ===============================================================
    // SIDE TRAY (full screen only): the plate's own layers / sites panel slides away so the map can use
    // the whole screen. In the normal page view the panel stays exactly as the plate designed it.
    // ===============================================================
    function findSidePanel() {
      var selectors = TRAY_SELECTOR ? [TRAY_SELECTOR] : [
        '#sidebar', '#layers-panel', '#layer-panel', '#layers', '.layers-panel', '.layer-panel', '.sidebar-layers',
        '.panel-layers', '[data-panel="layers"]', '#controls', '.controls-panel', '.map-sidebar', '.side-panel',
        'aside', '.sidebar'
      ];
      for (var i = 0; i < selectors.length; i++) {
        var list;
        try { list = document.querySelectorAll(selectors[i]); } catch (e) { continue; }
        for (var j = 0; j < list.length; j++) {
          var el = list[j];
          if (el === container || el.contains(container) || container.contains(el)) continue;
          var r = el.getBoundingClientRect();
          if (r.width < 120 || r.height < 120) continue;                 // not a real side panel
          return el;
        }
      }
      return null;
    }

    var trayState = null, trayPanelCache = null, trayWarned = false;
    trayHook = function (fullScreen) {
      if (!TRAY_ENABLED) return;
      if (fullScreen) enableTray(); else disableTray();
    };
    if (fsRefreshHook) setTimeout(function () { fsRefreshHook(); }, 0);      // a plate opened inside full screen gets its tray at once

    function enableTray() {
      if (trayState) return;
      var panel = (trayPanelCache && document.body.contains(trayPanelCache)) ? trayPanelCache : findSidePanel();
      if (!panel) {
        if (!trayWarned) {
          trayWarned = true;
          console.info('[basemap-switcher] tray: no side panel found on this plate. Set TRAY_SELECTOR at the top of ' +
            'basemap-switcher.js (for example "#sidebar") if you want the layers panel to slide away in full screen.');
        }
        return;
      }
      trayPanelCache = panel;
      trayState = buildTray(panel);
    }
    function disableTray() {
      if (!trayState) return;
      var st = trayState;
      trayState = null;
      st.destroy();
    }

    function buildTray(panel) {
      var undo = [], timers = [], isOpen = false;
      function later(fn, ms) { timers.push(setTimeout(fn, ms)); }
      function forceStyle(el, prop, val) {
        var old = el.style.getPropertyValue(prop), pr = el.style.getPropertyPriority(prop);
        el.style.setProperty(prop, val, 'important');
        undo.push(function () { if (old) el.style.setProperty(prop, old, pr); else el.style.removeProperty(prop); });
      }

      var r0 = panel.getBoundingClientRect();
      var cr = container.getBoundingClientRect();
      var side = (r0.left + r0.width / 2) > (cr.left + cr.width / 2) ? 'right' : 'left';
      var w = Math.max(260, Math.min(420, Math.round(r0.width)));
      var transparent = /rgba\(\s*0,\s*0,\s*0,\s*0\s*\)|transparent/.test(getComputedStyle(panel).backgroundColor);

      var root = document.documentElement, prevW = root.style.getPropertyValue('--bms-tray-w');
      root.style.setProperty('--bms-tray-w', w + 'px');
      undo.push(function () { if (prevW) root.style.setProperty('--bms-tray-w', prevW); else root.style.removeProperty('--bms-tray-w'); });

      var cls = ['bms-tray', side === 'right' ? 'bms-tray-right' : 'bms-tray-left'];
      cls.forEach(function (c) { panel.classList.add(c); });
      undo.push(function () { cls.concat('bms-tray-open').forEach(function (c) { panel.classList.remove(c); }); });
      if (transparent) forceStyle(panel, 'background', '#fff');
      if ('inert' in panel) {
        var wasInert = panel.inert;
        panel.inert = true;
        undo.push(function () { panel.inert = wasInert; });
      }

      // the panel no longer takes space: let the map use the full width
      var parent = panel.parentElement;
      try {
        var pcs = parent && getComputedStyle(parent);
        if (pcs && /grid/.test(pcs.display)) {
          forceStyle(parent, 'grid-template-columns', 'minmax(0,1fr)');
          forceStyle(parent, 'grid-template-areas', 'none');
        }
      } catch (e) {}
      var widened = false;
      function fillMap() {
        var r = container.getBoundingClientRect();
        if (!widened && r.width < window.innerWidth - 24) {              // the page still reserves room for the panel
          widened = true;
          forceStyle(container, 'margin-left', '0');
          forceStyle(container, 'margin-right', '0');
          forceStyle(container, side, '0');
          forceStyle(container, 'width', '100%');
        }
        map.invalidateSize();
      }
      later(fillMap, 60);
      later(fillMap, 600);
      map.invalidateSize();

      var handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'bms-tray-handle ' + (side === 'right' ? 'bms-handle-right' : 'bms-handle-left');
      handle.innerHTML = icon('<path d="M12 3 2.5 8 12 13l9.5-5z"/><path d="m2.5 12.5 9.5 5 9.5-5"/>') + '<span>Layers</span>';
      handle.title = 'Layers and site details (or swipe in from the ' + side + ' edge)';
      handle.setAttribute('aria-expanded', 'false');
      document.body.appendChild(handle);

      function setOpen(open) {
        isOpen = !!open;
        panel.classList.toggle('bms-tray-open', isOpen);
        handle.classList.toggle('bms-tray-open', isOpen);
        handle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if ('inert' in panel) panel.inert = !isOpen;
        later(function () { map.invalidateSize(); }, 300);
      }
      handle.onclick = function () { setOpen(!isOpen); };
      function onKey(ev) { if (ev.key === 'Escape' && isOpen) setOpen(false); }
      function onMapClick() { if (isOpen && window.innerWidth < 900) setOpen(false); }   // small screens: tap the map to close
      document.addEventListener('keydown', onKey);
      map.on('click', onMapClick);

      // swipe in from the screen edge to open, swipe back to close
      var sx = 0, sy = 0, mode = null;
      function onTouchStart(ev) {
        mode = null;
        if (ev.touches.length !== 1) return;
        var t = ev.touches[0];
        sx = t.clientX; sy = t.clientY;
        var edge = side === 'left' ? sx <= 24 : sx >= window.innerWidth - 24;
        if (!isOpen && edge) mode = 'open';
        else if (isOpen && panel.contains(ev.target)) mode = 'close';
      }
      function onTouchEnd(ev) {
        if (!mode) return;
        var t = ev.changedTouches[0];
        var dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dy) > Math.abs(dx)) { mode = null; return; }        // mostly vertical: a scroll, not a swipe
        var toward = side === 'left' ? dx : -dx;
        if (mode === 'open' && toward > 50) setOpen(true);
        else if (mode === 'close' && toward < -50) setOpen(false);
        mode = null;
      }
      document.addEventListener('touchstart', onTouchStart, { passive: true });
      document.addEventListener('touchend', onTouchEnd, { passive: true });

      console.info('[basemap-switcher] full screen: side panel is now a tray:',
        panel.id ? '#' + panel.id : panel.tagName.toLowerCase() + (panel.className ? '.' + String(panel.className).split(' ')[0] : ''));

      return {
        destroy: function () {
          timers.forEach(clearTimeout);
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('touchstart', onTouchStart);
          document.removeEventListener('touchend', onTouchEnd);
          map.off('click', onMapClick);
          if (handle.parentNode) handle.parentNode.removeChild(handle);
          for (var i = undo.length - 1; i >= 0; i--) { try { undo[i](); } catch (e) {} }
          setTimeout(function () { map.invalidateSize(); }, 50);
        }
      };
    }

    console.log('[basemap-switcher] Basemaps, imagery comparison and measuring tools added (v3.29)');
  }

  function start() {
    waitForMap(function (map) {
      whenReady(map, function () { addBasemapSwitcher(map); });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
