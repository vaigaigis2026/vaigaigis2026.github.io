/**
 * basemap-switcher.js  (v3: performance-tuned + archaeology / spatial-analysis toolkit)
 * ---------------------------------------------------------------
 * Injected into every map plate from the atlas index.html.
 * Adds extra basemaps, overlays and analysis tools to whatever
 * Leaflet map already exists in the plate. No API keys needed.
 * Nothing heavy loads until the plate is visible, and every overlay
 * is OFF by default (it only requests tiles when you switch it on).
 *
 * BASEMAPS
 *   OpenStreetMap (existing), Esri World Imagery, OpenTopoMap,
 *   Sentinel-2 cloudless 2016/2018/2020/2022/2024 (EOX),
 *   NASA MODIS true colour, Esri Wayback snapshots (on demand, cached)
 *
 * OVERLAYS
 *   Terrain  : Hillshade (Esri), Slope and Aspect (computed in the browser
 *              from open Terrarium elevation tiles)
 *   Geology  : Macrostrat; optional GSI Bhukosh (needs a URL, see CONFIG)
 *   Water    : JRC Global Surface Water (occurrence, seasonality), GEBCO
 *   Soil     : ISRIC SoilGrids (pH, clay, sand, organic carbon)
 *   Land     : ESA WorldCover 10 m, Bhuvan LULC 50K, NASA MODIS NDVI,
 *              GHSL built-up (needs a layer name, see CONFIG)
 *   Heritage : OSM historic sites, OSM tanks/ponds/wells, Wikidata
 *              heritage monuments (all fetched live for the map view)
 *   Local    : optional GeoJSON files (HydroRIVERS, taluk boundaries),
 *              optional georeferenced historical maps (Allmaps)
 *   Analysis : site-density heatmap and count-bubble clusters, built
 *              from whatever markers the plate currently shows
 *
 * TOOLS (buttons under the zoom control)
 *   Swipe, Line, Area, Profile (elevation), Elev (click for elevation),
 *   Analyze (nearest-neighbour index, distance to lines, buffer + count)
 *
 * Works with the existing plates without modifying their source.
 * ---------------------------------------------------------------
 */
(function () {
  'use strict';

  // Prevent double-injection
  if (window.__VAIGAI_BASEMAP_SWITCHER__) return;
  window.__VAIGAI_BASEMAP_SWITCHER__ = true;

  // ===============================================================
  // CONFIG - edit these if something does not load
  // ===============================================================

  // --- Bhuvan LULC 50K (state specific; NOT verified for Tamil Nadu) ---
  var BHUVAN_WMS_URL = 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/wms';
  var BHUVAN_LULC_LAYER = 'lulc:TN_LULC50K_1112';

  // --- Esri Wayback ---
  var WAYBACK_CONFIG_URL =
    'https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json';
  var WAYBACK_TILE_URL =
    'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{rel}/{z}/{y}/{x}';
  var WAYBACK_YEARS = [2014, 2016, 2018, 2020, 2022];
  var WAYBACK_CACHE_KEY = 'vaigai_wayback_v1';
  var WAYBACK_CACHE_DAYS = 7;

  // --- Sentinel-2 cloudless (EOX) ---
  var SENTINEL_MAX_ZOOM = 14;
  var SENTINEL_YEARS = [2016, 2018, 2020, 2022, 2024];

  // --- Elevation tiles (open Terrarium format, AWS) used for slope/aspect/profile ---
  var TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

  // --- Live data services ---
  var OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
  var WIKIDATA_SPARQL_URL = 'https://query.wikidata.org/sparql';

  // --- Optional: fill these in to switch the layer on (empty = layer is skipped) ---
  // GHSL built-up (JRC). Base URL below is the JRC GeoServer; the exact layer
  // name for the epoch you want must be copied from the JRC/GHSL "WMS" page.
  var GHSL_WMS_URL = 'https://geospatial.jrc.ec.europa.eu/geoserver/gwc/service/wms';
  var GHSL_LAYER = '';
  // GSI Bhukosh geology / minerals: paste a WMS URL and layer name if the
  // service allows browser access.
  var GSI_WMS_URL = '';
  var GSI_LAYER = '';
  // Allmaps georeferenced historical maps: add {name, id} for each map you
  // georeferenced or found at allmaps.org (id = Allmaps map id).
  var ALLMAPS = [
    // { name: 'Madurai 1880 (example)', id: 'PASTE_ALLMAPS_ID' }
  ];
  // Local GeoJSON files (clip them in QGIS first, they are large worldwide).
  // Paths are relative to the plate html file. Remove a line to drop a layer.
  var LOCAL_LAYERS = [
    { name: 'Rivers — HydroRIVERS, local file', purpose: 'Rivers and settlement links', url: '../data/hydrorivers.geojson',
      style: { color: '#1f78b4', weight: 1.5 }, lines: true },
    { name: 'Taluk boundaries — DataMeet, local file', purpose: 'Administrative units for context', url: '../data/datameet_taluks.geojson',
      style: { color: '#6a3d9a', weight: 1.2, fill: false } }
  ];

  // --- Analysis library (loaded only when you press Analyze) ---
  var TURF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/Turf.js/6.5.0/turf.min.js';

  // Options shared by all tile layers: lighter on network and memory.
  var TILE_PERF = {
    updateWhenZooming: false,
    keepBuffer: 1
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

  function fmtDist(m) {
    return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(2) + ' km';
  }

  function fmtArea(m2) {
    return (m2 / 1e4).toFixed(1) + ' ha (' + (m2 / 1e6).toFixed(3) + ' km²)';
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
    var css =
      '.leaflet-control-layers-list{max-height:62vh;overflow-y:auto;}' +
      '.bms-purpose{display:block;font-size:11px;font-style:italic;color:#666;line-height:1.3;}' +
      '.bms-group{font:bold 11px sans-serif;color:#fff;background:#546e7a;padding:3px 8px;margin:6px -10px 4px -6px;}' +
      '.bms-tools{display:flex;flex-direction:column;background:#fff;}' +
      '.bms-tools button{font:12px/1.2 sans-serif;padding:6px 8px;border:0;border-bottom:1px solid #ccc;' +
      'background:#fff;color:#222;cursor:pointer;text-align:left;min-width:64px;}' +
      '.bms-tools button:last-child{border-bottom:0;}' +
      '.bms-tools button:hover{background:#f0f0f0;}' +
      '.bms-tools button.bms-on{background:#ffe0b2;font-weight:bold;}' +
      '.bms-panel{position:absolute;left:10px;bottom:30px;z-index:1000;width:300px;max-width:calc(100% - 90px);' +
      'background:rgba(255,255,255,.96);border-radius:6px;box-shadow:0 1px 6px rgba(0,0,0,.4);' +
      'font:12px/1.45 sans-serif;color:#222;}' +
      '.bms-panel-title{font-weight:bold;padding:6px 10px;border-bottom:1px solid #ddd;}' +
      '.bms-panel-body{padding:8px 10px;max-height:40vh;overflow-y:auto;}' +
      '.bms-panel-body select,.bms-panel-body input{font:12px sans-serif;max-width:100%;}' +
      '.bms-panel-btns{display:flex;flex-wrap:wrap;gap:4px;padding:6px 10px;border-top:1px solid #ddd;}' +
      '.bms-panel-btns button{font:12px sans-serif;padding:3px 8px;cursor:pointer;}' +
      '.bms-res{margin-top:6px;padding-top:6px;border-top:1px dashed #ccc;}' +
      '.bms-swipe{position:absolute;top:0;bottom:0;width:4px;margin-left:-2px;background:#fff;' +
      'box-shadow:0 0 4px rgba(0,0,0,.6);z-index:1000;cursor:ew-resize;touch-action:none;}' +
      '.bms-swipe:after{content:"\\21C6";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);' +
      'width:30px;height:30px;line-height:30px;text-align:center;border-radius:50%;background:#fff;' +
      'box-shadow:0 0 4px rgba(0,0,0,.6);font-size:16px;}';
    var st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);
  }

  // ---------------- find the Leaflet map ----------------
  function waitForMap(callback, attempts) {
    attempts = attempts || 0;
    if (attempts > 60) {
      console.warn('[basemap-switcher] No Leaflet map found after waiting');
      return;
    }
    if (typeof map !== 'undefined' && map && typeof L !== 'undefined' && map instanceof L.Map) {
      callback(map);
      return;
    }
    if (window.map && typeof L !== 'undefined' && window.map instanceof L.Map) {
      callback(window.map);
      return;
    }
    setTimeout(function () { waitForMap(callback, attempts + 1); }, 100);
  }

  // ---------------- run only when visible and idle ----------------
  function whenReady(map, fn) {
    var started = false;

    function go() {
      if (started) return;
      started = true;
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(fn, { timeout: 1500 });
      } else {
        setTimeout(fn, 200);
      }
    }

    var el = map.getContainer();
    if (typeof IntersectionObserver === 'function' && el) {
      var io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            io.disconnect();
            go();
            return;
          }
        }
      });
      io.observe(el);
      setTimeout(function () { io.disconnect(); go(); }, 4000); // safety net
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
  // Terrarium elevation tiles: decode, cache, elevation lookup
  // ===============================================================
  var terrCache = {};
  var terrKeys = [];

  function loadTerrTile(z, x, y) {
    var n = Math.pow(2, z);
    x = ((x % n) + n) % n;
    if (y < 0 || y >= n) return Promise.resolve(null);
    var key = z + '/' + x + '/' + y;
    if (terrCache[key]) return terrCache[key];
    var p = new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        try {
          var c = document.createElement('canvas');
          c.width = c.height = 256;
          var ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0);
          resolve(ctx.getImageData(0, 0, 256, 256).data);
        } catch (e) { resolve(null); }
      };
      img.onerror = function () { resolve(null); };
      img.src = TERRARIUM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    });
    terrCache[key] = p;
    terrKeys.push(key);
    if (terrKeys.length > 90) delete terrCache[terrKeys.shift()];
    return p;
  }

  function terrElev(d, i) { // i = pixel index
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

  var SLOPE_COLORS = [
    [2, [26, 150, 65]], [5, [166, 217, 106]], [10, [255, 255, 191]],
    [20, [253, 174, 97]], [35, [215, 25, 28]], [999, [122, 1, 119]]
  ];
  var ASPECT_COLORS = [ // N, NE, E, SE, S, SW, W, NW
    [215, 48, 39], [252, 141, 89], [254, 224, 139], [217, 239, 139],
    [145, 207, 96], [26, 152, 80], [69, 117, 180], [145, 191, 219]
  ];

  function paintTerrain(canvas, d, z, ty, kind) {
    var ctx = canvas.getContext('2d');
    var img = ctx.createImageData(256, 256);
    var o = img.data;
    var n = Math.pow(2, z);
    var latc = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + 0.5) / n))) * 180 / Math.PI;
    var res = 156543.03392 * Math.cos(latc * Math.PI / 180) / n; // metres per pixel
    var el = new Float32Array(65536);
    var i;
    for (i = 0; i < 65536; i++) el[i] = terrElev(d, i);

    function E(x, y) {
      x = x < 0 ? 0 : (x > 255 ? 255 : x);
      y = y < 0 ? 0 : (y > 255 ? 255 : y);
      return el[y * 256 + x];
    }

    for (var y = 0; y < 256; y++) {
      for (var x = 0; x < 256; x++) {
        var h = E(x, y);
        if (h <= 0) continue; // sea / no data: leave transparent
        var a = E(x - 1, y - 1), b = E(x, y - 1), c = E(x + 1, y - 1);
        var dd = E(x - 1, y), f = E(x + 1, y);
        var g = E(x - 1, y + 1), hh = E(x, y + 1), ii = E(x + 1, y + 1);
        var dzdx = ((c + 2 * f + ii) - (a + 2 * dd + g)) / (8 * res);
        var dzdy = ((a + 2 * b + c) - (g + 2 * hh + ii)) / (8 * res); // north minus south
        var slope = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy)) * 180 / Math.PI;
        var col = null;
        if (kind === 'slope') {
          for (var k = 0; k < SLOPE_COLORS.length; k++) {
            if (slope < SLOPE_COLORS[k][0]) { col = SLOPE_COLORS[k][1]; break; }
          }
        } else {
          if (slope < 0.3) continue; // flat: no meaningful aspect
          var asp = Math.atan2(dzdy, -dzdx) * 180 / Math.PI;
          if (asp < 0) asp = 90 - asp;
          else if (asp > 90) asp = 360 - asp + 90;
          else asp = 90 - asp;
          col = ASPECT_COLORS[Math.floor(((asp + 22.5) % 360) / 45)];
        }
        var p = (y * 256 + x) * 4;
        o[p] = col[0]; o[p + 1] = col[1]; o[p + 2] = col[2]; o[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function makeTerrainLayer(kind, attribution) {
    var T = L.GridLayer.extend({
      createTile: function (coords, done) {
        var cv = document.createElement('canvas');
        cv.width = cv.height = 256;
        loadTerrTile(coords.z, coords.x, coords.y).then(function (d) {
          if (d) paintTerrain(cv, d, coords.z, coords.y, kind);
          done(null, cv);
        }, function () { done(null, cv); });
        return cv;
      }
    });
    return new T({
      maxNativeZoom: 14, maxZoom: 18, opacity: 0.6,
      updateWhenZooming: false, keepBuffer: 1, attribution: attribution
    });
  }

  // ===============================================================
  // Canvas overlay for site-density heatmap and cluster bubbles
  // (built from the markers the plate currently has on the map)
  // ===============================================================
  function collectPoints(map) {
    var out = [];
    map.eachLayer(function (l) {
      if (l._bmsOwn) return;
      if (l instanceof L.Marker || l instanceof L.CircleMarker) {
        var ll = l.getLatLng && l.getLatLng();
        if (ll) out.push(ll);
      }
    });
    return out;
  }

  var HEAT_RADIUS = 32;
  var heatLut = null;
  function getHeatLut() {
    if (heatLut) return heatLut;
    var c = document.createElement('canvas');
    c.width = 1; c.height = 256;
    var ctx = c.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0.0, 'rgba(0,0,255,1)');
    g.addColorStop(0.3, 'rgba(0,255,255,1)');
    g.addColorStop(0.55, 'rgba(0,255,0,1)');
    g.addColorStop(0.8, 'rgba(255,255,0,1)');
    g.addColorStop(1.0, 'rgba(255,0,0,1)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1, 256);
    heatLut = ctx.getImageData(0, 0, 1, 256).data;
    return heatLut;
  }

  function makeCanvasLayer(kind, notify) {
    var CL = L.Layer.extend({
      onAdd: function (m) {
        this._map = m;
        this._notified = false;
        var c = this._canvas = document.createElement('canvas');
        c.className = 'leaflet-zoom-hide';
        c.style.cssText = 'position:absolute;pointer-events:none;';
        m.getPanes().overlayPane.appendChild(c);
        m.on('moveend resize layeradd layerremove', this._schedule, this);
        this._schedule();
      },
      onRemove: function (m) {
        m.off('moveend resize layeradd layerremove', this._schedule, this);
        clearTimeout(this._t);
        if (this._canvas && this._canvas.parentNode) this._canvas.parentNode.removeChild(this._canvas);
        this._canvas = null;
      },
      _schedule: function () {
        var self = this;
        clearTimeout(this._t);
        this._t = setTimeout(function () { self._draw(); }, 150);
      },
      _say: function (text) {
        if (notify && !this._notified) { this._notified = true; notify(text); }
      },
      _draw: function () {
        var m = this._map, c = this._canvas;
        if (!m || !c) return;
        var size = m.getSize();
        c.width = size.x;
        c.height = size.y;
        L.DomUtil.setPosition(c, m.containerPointToLayerPoint([0, 0]));
        var pts = collectPoints(m);
        if (pts.length > 6000) pts = pts.slice(0, 6000);
        if (kind === 'heat') this._heat(c, m, pts, size);
        else this._clusters(c, m, pts, size);
      },
      _heat: function (c, m, pts, size) {
        var ctx = c.getContext('2d', { willReadFrequently: true });
        var r = HEAT_RADIUS;
        var brush = document.createElement('canvas');
        brush.width = brush.height = r * 2;
        var bctx = brush.getContext('2d');
        var g = bctx.createRadialGradient(r, r, 0, r, r, r);
        g.addColorStop(0, 'rgba(0,0,0,0.25)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        bctx.fillStyle = g;
        bctx.fillRect(0, 0, r * 2, r * 2);
        var shown = 0;
        for (var i = 0; i < pts.length; i++) {
          var p = m.latLngToContainerPoint(pts[i]);
          if (p.x < -r || p.y < -r || p.x > size.x + r || p.y > size.y + r) continue;
          ctx.drawImage(brush, p.x - r, p.y - r);
          shown++;
        }
        if (!shown) { this._say('No site markers are showing in this view.'); return; }
        var img = ctx.getImageData(0, 0, size.x, size.y);
        var d = img.data, maxA = 0, k;
        for (k = 3; k < d.length; k += 4) if (d[k] > maxA) maxA = d[k];
        if (maxA) {
          var lut = getHeatLut();
          for (k = 0; k < d.length; k += 4) {
            var a = d[k + 3];
            if (!a) continue;
            var idx = Math.min(255, Math.round(a / maxA * 255));
            d[k] = lut[idx * 4]; d[k + 1] = lut[idx * 4 + 1]; d[k + 2] = lut[idx * 4 + 2];
            d[k + 3] = Math.min(200, 70 + idx * 0.6);
          }
          ctx.putImageData(img, 0, 0);
        }
        this._say(shown + ' sites in view. Colours show relative density (red = densest).');
      },
      _clusters: function (c, m, pts, size) {
        var ctx = c.getContext('2d');
        var cell = 60, cells = {}, shown = 0;
        for (var i = 0; i < pts.length; i++) {
          var p = m.latLngToContainerPoint(pts[i]);
          if (p.x < 0 || p.y < 0 || p.x > size.x || p.y > size.y) continue;
          var key = Math.floor(p.x / cell) + ':' + Math.floor(p.y / cell);
          var cl = cells[key] || (cells[key] = { n: 0, x: 0, y: 0 });
          cl.n++; cl.x += p.x; cl.y += p.y;
          shown++;
        }
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold 12px sans-serif';
        Object.keys(cells).forEach(function (k) {
          var cl = cells[k];
          if (cl.n < 2) return; // single sites are already visible as markers
          var x = cl.x / cl.n, y = cl.y / cl.n;
          var rad = 10 + Math.sqrt(cl.n) * 3;
          ctx.beginPath();
          ctx.arc(x, y, rad, 0, Math.PI * 2);
          ctx.fillStyle = cl.n < 10 ? 'rgba(110,200,110,.8)' : (cl.n < 50 ? 'rgba(240,200,60,.85)' : 'rgba(240,120,60,.9)');
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = 'rgba(255,255,255,.9)';
          ctx.stroke();
          ctx.fillStyle = '#222';
          ctx.fillText(String(cl.n), x, y);
        });
        this._say(shown + ' sites in view, grouped in 60 px cells (bubbles show counts).');
      }
    });
    return new CL();
  }

  // ===============================================================
  // Main
  // ===============================================================
  function addBasemapSwitcher(map) {
    injectCss();

    // ---------------- notice (short message at bottom of the map) ----------------
    var notice = null;
    function showNotice(text, ms) {
      if (!notice) {
        notice = document.createElement('div');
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

    // Log one warning (and show one notice) if a layer fails to load
    function warnOnce(layer, label) {
      var warned = false;
      layer.on('tileerror', function () {
        if (warned) return;
        warned = true;
        console.warn('[basemap-switcher] Tiles failed to load for: ' + label +
          '. The layer name may be wrong, or the service may be blocked, offline or have no data here.');
        showNotice('"' + label + '" did not load here (service offline, no coverage, or wrong layer name).', 5000);
      });
    }

    // ---------------- registries ----------------
    var baseMaps = {}, overlays = {}, baseRegistry = {}, groupOf = {}, ovZ = 10;
    var GRP_BASE = 'Basemaps';
    var GRP_S2 = 'Year-wise comparison: Sentinel-2, oldest to newest';
    var GRP_WB = 'Year-wise comparison: Esri Wayback (release dates), oldest to newest';
    // Layer names shown in the control: title, with a short "why view this" line under it
    function label(title, purpose) {
      return title + '<span class="bms-purpose">(' + purpose + ')</span>';
    }
    function addBase(title, layer, purpose, group) {
      var key = label(title, purpose);
      baseMaps[key] = layer;
      baseRegistry[title] = layer;      // plain title, used by the Swipe tool
      groupOf[key] = group || GRP_BASE;
      if (layer.setZIndex) layer.setZIndex(1);   // all basemaps at the bottom
    }
    function addOverlay(title, layer, purpose) {
      overlays[label(title, purpose)] = layer;
      if (layer.setZIndex) layer.setZIndex(ovZ++); // overlays always above basemaps
    }

    // ---------------- Basemaps ----------------
    var esriImagery = tile(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        maxZoom: 18, maxNativeZoom: 18
      }
    );

    // Detect the existing base layer (usually OSM)
    var existingBase = null;
    map.eachLayer(function (layer) {
      if (layer instanceof L.TileLayer && !existingBase) {
        var url = layer._url || '';
        if (url.indexOf('openstreetmap') > -1 || url.indexOf('tile') > -1) existingBase = layer;
      }
    });

    addBase('OpenStreetMap', existingBase || L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors', maxZoom: 19
    }), 'Roads, villages, place names');
    addBase('Esri World Imagery', esriImagery, 'Spot mounds, fields, channels');

    addBase('OpenTopoMap', tile(
      'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      { attribution: 'Map data: © OpenStreetMap contributors, SRTM | Style: © OpenTopoMap (CC-BY-SA)', maxZoom: 17 }
    ), 'Contours and terrain form');

    var gibsTrue = tile(
      'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg',
      { attribution: 'Imagery: NASA GIBS / EOSDIS (MODIS Terra)', maxZoom: 18, maxNativeZoom: 9 }
    );
    warnOnce(gibsTrue, 'NASA MODIS true colour');
    addBase('NASA MODIS true colour', gibsTrue, 'Regional landscape context');

    // Sentinel-2 cloudless mosaics, one per year (compare change over time)
    var sentinelLayers = [];
    SENTINEL_YEARS.forEach(function (yr) {
      var s2 = tile(
        'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-' + yr + '_3857/default/g/{z}/{y}/{x}.jpg',
        {
          attribution: 'Sentinel-2 cloudless ' + yr + ' — https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data ' + yr + ')',
          maxZoom: 18, maxNativeZoom: SENTINEL_MAX_ZOOM
        }
      );
      if (yr !== 2020) warnOnce(s2, 'Sentinel-2 cloudless ' + yr);
      sentinelLayers.push(s2);
      addBase('Sentinel-2 cloudless ' + yr, s2, 'Land cover in ' + yr, GRP_S2);
    });

    // ---------------- Overlays: terrain ----------------
    addOverlay('Hillshade', tile(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Hillshade: Esri, USGS, NOAA', maxZoom: 18, maxNativeZoom: 15, opacity: 0.5 }
    ), 'Reveals mounds and terraces');

    var terrAttr = 'Slope/aspect computed in the browser from Terrarium elevation tiles (open data: SRTM, ' +
      'NASADEM and others, hosted by Mapzen/AWS)';
    addOverlay('Slope — open DEM', makeTerrainLayer('slope', terrAttr), 'Steepness affecting settlement choice');
    addOverlay('Aspect — open DEM', makeTerrainLayer('aspect', terrAttr), 'Direction sites face');

    // ---------------- Overlays: geology ----------------
    var geology = tile('https://tiles.macrostrat.org/carto/{z}/{x}/{y}.png', {
      attribution: 'Geology: Macrostrat (CC BY 4.0) and original map providers', maxZoom: 18, opacity: 0.6
    });
    warnOnce(geology, 'Macrostrat geology');
    addOverlay('Geology — Macrostrat', geology, 'Rock types, raw materials');

    if (GSI_WMS_URL && GSI_LAYER) {
      var gsi = wms(GSI_WMS_URL, {
        layers: GSI_LAYER, format: 'image/png', transparent: true, version: '1.1.1',
        attribution: 'Geology: Geological Survey of India (Bhukosh)', opacity: 0.6
      });
      warnOnce(gsi, 'GSI Bhukosh geology');
      addOverlay('Geology 1:50K — GSI Bhukosh', gsi, 'Detailed local rock units');
    }

    // ---------------- Overlays: water ----------------
    var gebco = wms('https://wms.gebco.net/mapserv?', {
      layers: 'GEBCO_LATEST', format: 'image/png', transparent: true, version: '1.1.1',
      attribution: 'Bathymetry: GEBCO', opacity: 0.6
    });
    warnOnce(gebco, 'GEBCO bathymetry');
    addOverlay('Bathymetry — GEBCO', gebco, 'Ancient shorelines and shelf');

    var gswOcc = tile('https://storage.googleapis.com/global-surface-water/maptiles/occurrence/{z}/{x}/{y}.png', {
      attribution: 'Surface water: EC JRC / Google (Pekel et al. 2016)', maxZoom: 18, maxNativeZoom: 13, opacity: 0.8
    });
    var gswSea = tile('https://storage.googleapis.com/global-surface-water/maptiles/seasonality/{z}/{x}/{y}.png', {
      attribution: 'Surface water: EC JRC / Google (Pekel et al. 2016)', maxZoom: 18, maxNativeZoom: 13, opacity: 0.8
    });
    warnOnce(gswOcc, 'JRC surface water occurrence');
    warnOnce(gswSea, 'JRC surface water seasonality');
    addOverlay('Surface water occurrence — JRC', gswOcc, 'Tanks, wetlands, palaeochannels');
    addOverlay('Surface water seasonality — JRC', gswSea, 'Seasonal versus permanent water');

    // ---------------- Overlays: soil (ISRIC SoilGrids, 0-5 cm) ----------------
    [
      ['phh2o', 'Soil pH', 'phh2o_0-5cm_mean', 'Soil chemistry for farming'],
      ['clay', 'Soil clay content', 'clay_0-5cm_mean', 'Soil texture, water retention'],
      ['sand', 'Soil sand content', 'sand_0-5cm_mean', 'Light soils, easy tillage'],
      ['soc', 'Soil organic carbon', 'soc_0-5cm_mean', 'Soil fertility indicator']
    ].forEach(function (s) {
      var sg = wms('https://maps.isric.org/mapserv?map=/map/' + s[0] + '.map', {
        layers: s[2], format: 'image/png', transparent: true, version: '1.1.1',
        attribution: 'Soil: ISRIC SoilGrids (CC BY 4.0)', opacity: 0.7
      });
      warnOnce(sg, s[1] + ' (SoilGrids)');
      addOverlay(s[1] + ' — SoilGrids', sg, s[3]);
    });

    // ---------------- Overlays: land cover / vegetation / settlement ----------------
    var worldCover = wms('https://services.terrascope.be/wms/v2', {
      layers: 'WORLDCOVER_2021_MAP', format: 'image/png', transparent: true, version: '1.1.1',
      attribution: 'Land cover: ESA WorldCover 2021 (CC BY 4.0)', opacity: 0.7
    });
    warnOnce(worldCover, 'ESA WorldCover');
    addOverlay('Land cover 10 m — ESA WorldCover', worldCover, 'Present land cover detail');

    var bhuvanLulc = wms(BHUVAN_WMS_URL, {
      layers: BHUVAN_LULC_LAYER, format: 'image/png', transparent: true, version: '1.1.1',
      attribution: 'LULC 50K: Bhuvan, ISRO/NRSC', opacity: 0.7
    });
    warnOnce(bhuvanLulc, 'Bhuvan LULC (' + BHUVAN_LULC_LAYER + ')');
    addOverlay('Land use 50K — Bhuvan', bhuvanLulc, 'Indian land-use classes');

    var ndvi = tile(
      'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_NDVI_8Day/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png',
      { attribution: 'NDVI: NASA GIBS / EOSDIS (MODIS Terra)', maxZoom: 18, maxNativeZoom: 9, opacity: 0.7 }
    );
    warnOnce(ndvi, 'NASA MODIS NDVI');
    addOverlay('Vegetation NDVI — NASA MODIS', ndvi, 'Seasonal vegetation greenness');

    if (GHSL_WMS_URL && GHSL_LAYER) {
      var ghsl = wms(GHSL_WMS_URL, {
        layers: GHSL_LAYER, format: 'image/png', transparent: true, version: '1.1.1',
        attribution: 'Built-up: GHSL, European Commission JRC', opacity: 0.7
      });
      warnOnce(ghsl, 'GHSL built-up (' + GHSL_LAYER + ')');
      addOverlay('Built-up surface — GHSL', ghsl, 'Modern urban encroachment');
    }

    // Georeferenced historical maps (Allmaps), if any ids are configured
    ALLMAPS.forEach(function (am) {
      if (!am || !am.id || am.id.indexOf('PASTE') === 0) return;
      var hm = tile('https://allmaps.xyz/maps/' + am.id + '/{z}/{x}/{y}.png', {
        attribution: 'Historical map via Allmaps', maxZoom: 18, opacity: 0.8
      });
      warnOnce(hm, 'Allmaps ' + am.name);
      addOverlay('Historic map: ' + am.name, hm, 'Old maps, vanished features');
    });

    // ---------------- Overlays: live heritage data (OSM + Wikidata) ----------------
    // Generic helper: layer group that fetches data for the map view when switched on.
    function liveLayer(opts) {
      var group = L.layerGroup();
      var lastBounds = null, timer = null, ctrl = null, active = false;

      function clear() { group.clearLayers(); lastBounds = null; }

      function refresh() {
        if (!active) return;
        if (map.getZoom() < opts.minZoom) {
          clear();
          showNotice('Zoom in to level ' + opts.minZoom + ' or closer to load: ' + opts.label);
          return;
        }
        var b = map.getBounds();
        if (lastBounds && lastBounds.contains(b)) return; // already have this area
        var fb = b.pad(0.25);
        if (ctrl && ctrl.abort) ctrl.abort();
        ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
        showNotice('Loading ' + opts.label + '...', 2500);
        opts.fetcher(fb, ctrl ? ctrl.signal : undefined).then(function (items) {
          if (!active) return;
          group.clearLayers();
          items.forEach(function (it) {
            var m = L.circleMarker([it.lat, it.lng], {
              radius: 5, weight: 1.5, color: '#fff', fillColor: opts.color, fillOpacity: 0.95
            });
            m._bmsOwn = true;
            m.bindPopup(it.html);
            group.addLayer(m);
          });
          lastBounds = fb;
          showNotice(items.length + ' ' + opts.label + ' loaded' + (items.length >= opts.limit ? ' (limit reached, zoom in for more)' : ''));
        }).catch(function (err) {
          if (err && err.name === 'AbortError') return;
          console.warn('[basemap-switcher] ' + opts.label + ' failed', err);
          showNotice('Could not load ' + opts.label + ' (service busy or offline).', 5000);
        });
      }

      function schedule() { clearTimeout(timer); timer = setTimeout(refresh, 700); }

      group.on('add', function () { active = true; map.on('moveend', schedule); refresh(); });
      group.on('remove', function () {
        active = false; map.off('moveend', schedule);
        if (ctrl && ctrl.abort) ctrl.abort();
        clear();
      });
      return group;
    }

    function overpass(body, bbox, signal) {
      var bb = [bbox.getSouth(), bbox.getWest(), bbox.getNorth(), bbox.getEast()].join(',');
      var q = '[out:json][timeout:25];(' + body.replace(/\{bbox\}/g, '(' + bb + ')') + ');out center 400;';
      return fetch(OVERPASS_URL + '?data=' + encodeURIComponent(q), { signal: signal })
        .then(function (r) { if (!r.ok) throw new Error('Overpass ' + r.status); return r.json(); })
        .then(function (j) {
          var out = [];
          (j.elements || []).forEach(function (e) {
            var lat = e.lat != null ? e.lat : (e.center && e.center.lat);
            var lng = e.lon != null ? e.lon : (e.center && e.center.lon);
            if (lat == null || lng == null) return;
            var t = e.tags || {};
            var kind = t.historic || t.man_made || t.water || t.landuse || t.natural || 'feature';
            var html = '<b>' + esc(t.name || t['name:en'] || kind) + '</b><br>' + esc(kind) +
              (t.start_date ? '<br>Date: ' + esc(t.start_date) : '') +
              (t.heritage_operator ? '<br>Heritage: ' + esc(t.heritage_operator) : '') +
              '<br><a target="_blank" rel="noopener" href="https://www.openstreetmap.org/' + e.type + '/' + e.id + '">OSM ' + e.type + ' ' + e.id + '</a>';
            out.push({ lat: lat, lng: lng, html: html });
          });
          return out;
        });
    }

    var osmHeritage = liveLayer({
      label: 'OSM historic sites', minZoom: 11, limit: 400, color: '#8e24aa',
      fetcher: function (bb, sig) {
        return overpass('nwr["historic"~"^(archaeological_site|ruins|monument|fort|castle|tomb|city_gate|wayside_shrine|battlefield|heritage)$"]{bbox};', bb, sig);
      }
    });
    var osmWater = liveLayer({
      label: 'OSM tanks, ponds and wells', minZoom: 12, limit: 400, color: '#039be5',
      fetcher: function (bb, sig) {
        return overpass('nwr["natural"="water"]["water"~"^(reservoir|pond|lake|basin)$"]{bbox};' +
          'nwr["landuse"="reservoir"]{bbox};nwr["man_made"="water_well"]{bbox};', bb, sig);
      }
    });
    var wikiHeritage = liveLayer({
      label: 'Wikidata heritage monuments', minZoom: 8, limit: 500, color: '#e65100',
      fetcher: function (bb, sig) {
        var sparql =
          'SELECT ?item ?itemLabel ?coord (GROUP_CONCAT(DISTINCT ?dl; separator=", ") AS ?desig) WHERE {' +
          ' SERVICE wikibase:box { ?item wdt:P625 ?coord .' +
          ' bd:serviceParam wikibase:cornerSouthWest "Point(' + bb.getWest() + ' ' + bb.getSouth() + ')"^^geo:wktLiteral .' +
          ' bd:serviceParam wikibase:cornerNorthEast "Point(' + bb.getEast() + ' ' + bb.getNorth() + ')"^^geo:wktLiteral . }' +
          ' ?item wdt:P1435 ?d .' +
          ' SERVICE wikibase:label { bd:serviceParam wikibase:language "en". ?item rdfs:label ?itemLabel . ?d rdfs:label ?dl . }' +
          '} GROUP BY ?item ?itemLabel ?coord LIMIT 500';
        return fetch(WIKIDATA_SPARQL_URL + '?format=json&query=' + encodeURIComponent(sparql), { signal: sig })
          .then(function (r) { if (!r.ok) throw new Error('Wikidata ' + r.status); return r.json(); })
          .then(function (j) {
            var out = [];
            ((j.results && j.results.bindings) || []).forEach(function (b) {
              var m = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(b.coord && b.coord.value);
              if (!m) return;
              out.push({
                lat: parseFloat(m[2]), lng: parseFloat(m[1]),
                html: '<b>' + esc(b.itemLabel && b.itemLabel.value) + '</b><br>' +
                  esc(b.desig && b.desig.value) +
                  '<br><a target="_blank" rel="noopener" href="' + esc(b.item.value) + '">Wikidata entry</a>'
              });
            });
            return out;
          });
      }
    });
    addOverlay('Heritage sites — OSM, live', osmHeritage, 'Known sites to compare');
    addOverlay('Tanks, ponds, wells — OSM, live', osmWater, 'Tanks and wells nearby');
    addOverlay('Protected monuments — Wikidata, live', wikiHeritage, 'Officially protected monuments');

    // ---------------- Overlays: optional local GeoJSON files ----------------
    LOCAL_LAYERS.forEach(function (cfg) {
      var holder = L.layerGroup();
      var loaded = false;
      holder.on('add', function () {
        if (loaded) return;
        loaded = true;
        fetch(cfg.url)
          .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
          .then(function (data) {
            var gj = L.geoJSON(data, {
              style: function () { return cfg.style; },
              onEachFeature: function (f, lyr) {
                var p = f.properties || {}, rows = [];
                Object.keys(p).slice(0, 8).forEach(function (k) { rows.push('<b>' + esc(k) + '</b>: ' + esc(p[k])); });
                if (rows.length) lyr.bindPopup(rows.join('<br>'));
                lyr._bmsOwn = true;
                if (cfg.lines) lyr._bmsLines = true; // usable in "distance to lines"
              }
            });
            holder.addLayer(gj);
          })
          .catch(function () {
            loaded = false;
            showNotice('File not found: ' + cfg.url + '. Clip the data in QGIS, export as GeoJSON and put it there.', 6000);
          });
      });
      addOverlay(cfg.name, holder, cfg.purpose || 'Local reference layer');
    });

    // ---------------- Overlays: analysis (from the plate's markers) ----------------
    addOverlay('Site density heatmap', makeCanvasLayer('heat', showNotice), 'Where sites concentrate');
    addOverlay('Site clusters', makeCanvasLayer('cluster', showNotice), 'Site counts by area');

    // ---------------- Layers control ----------------
    // Layers control with group headers (Leaflet has none built in) and fixed
    // z-order (basemaps below, overlays above, however late a layer is added).
    var GroupedLayers = L.Control.Layers.extend({
      initialize: function (b, o, opts, groups) {
        this._groupOf = groups;
        L.Control.Layers.prototype.initialize.call(this, b, o, opts);
      },
      _update: function () {
        this._lastGroup = {};
        return L.Control.Layers.prototype._update.call(this);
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

    // ---------------- Esri Wayback (historical imagery), on demand ----------------
    // Release dates are MAP PUBLICATION dates, not image capture dates.
    function waybackLayer(rel) {
      var layer = tile(WAYBACK_TILE_URL.replace('{rel}', rel), {
        attribution: 'Tiles © Esri World Imagery Wayback — Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        maxZoom: 18, maxNativeZoom: 18
      });
      warnOnce(layer, 'Wayback release ' + rel);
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
        var lyr = waybackLayer(it.rel);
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
      waybackPromise = fetch(WAYBACK_CONFIG_URL)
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
        preconnect('https://tiles.maps.eox.at');
        loadWayback();
      };
      evs.forEach(function (ev) { ctl.addEventListener(ev, trigger, { passive: true }); });
    }

    // ---------------- Blurry Sentinel-2 fix when zoomed in ----------------
    function handOffIfTooZoomed() {
      if (map.getZoom() <= SENTINEL_MAX_ZOOM) return;
      for (var i = 0; i < sentinelLayers.length; i++) {
        if (map.hasLayer(sentinelLayers[i])) {
          map.removeLayer(sentinelLayers[i]);
          map.addLayer(esriImagery);
          showNotice('Sentinel-2 is 10 m resolution. Switched to Esri World Imagery for closer zoom.');
          return;
        }
      }
    }
    map.on('zoomend', handOffIfTooZoomed);
    map.on('baselayerchange', handOffIfTooZoomed);

    // ===============================================================
    // TOOLS: swipe, measure, elevation profile, analysis
    // ===============================================================
    var container = map.getContainer();

    // ---- floating panel ----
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

    // ---- shared drawing state ----
    var mode = null;            // null | 'line' | 'area' | 'profile' | 'elev'
    var drawKind = 'line';      // what the current drawing is (kept after Finish)
    var pts = [];               // drawn vertices (LatLng)
    var drawGroup = L.layerGroup().addTo(map);
    var shape = null, bufferShape = null;
    var dblZoomWas = map.doubleClickZoom && map.doubleClickZoom.enabled();
    var swipeState = { on: false, layer: null, div: null, pos: 0.5 };

    var toolButtons = {};
    function setActive(id) {
      Object.keys(toolButtons).forEach(function (k) {
        toolButtons[k].className = (k === id) ? 'bms-on' : '';
      });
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

    function ringArea(arr) { // spherical polygon area in m2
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
          '<canvas id="bms-prof" width="270" height="110" style="width:100%;background:#fafafa;border:1px solid #ddd"></canvas>' +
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

    function swipeSetLayer(name) {
      if (swipeState.layer) { map.removeLayer(swipeState.layer); swipeState.layer = null; }
      var src = baseRegistry[name];
      if (!src) return;
      var clone = new src.constructor(src._url, extend(src.options, { zIndex: 5 }));
      swipeState.layer = clone;
      clone.on('load', swipeUpdate);
      clone.addTo(map);
      swipeUpdate();
    }

    function swipeFillSelect() {
      var sel = panelBody.querySelector('#bms-sw');
      if (!sel) return;
      var keep = sel.value;
      sel.innerHTML = '';
      Object.keys(baseRegistry).forEach(function (n) {
        var o = document.createElement('option');
        o.value = n; o.textContent = n;
        sel.appendChild(o);
      });
      sel.value = keep || 'Esri World Imagery';
      if (!sel.value) sel.selectedIndex = 0;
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

      showPanel('Swipe compare',
        'Left side: the basemap currently selected in the layer control.<br>Right side: ' +
        '<select id="bms-sw"></select><br><small>Drag the white bar. Wayback years appear once the layer list has loaded.</small>',
        [{ label: 'Stop', fn: function () { stopSwipe(); hidePanel(); } }]);
      swipeFillSelect();
      var sel = panelBody.querySelector('#bms-sw');
      sel.onchange = function () { swipeSetLayer(sel.value); };
      swipeSetLayer(sel.value);
      loadWayback().then(function () { if (swipeState.on) swipeFillSelect(); });
    }

    function stopSwipe() {
      if (!swipeState.on) return;
      swipeState.on = false;
      map.off('move zoom resize', swipeUpdate);
      if (swipeState.layer) { map.removeLayer(swipeState.layer); swipeState.layer = null; }
      if (swipeState.div && swipeState.div.parentNode) swipeState.div.parentNode.removeChild(swipeState.div);
      swipeState.div = null;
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
      if (P.length > 5000) { setResult('Too many points (' + P.length + '). Filter the plate first.'); return; }
      setResult('Calculating...');
      loadTurf().then(function (turf) {
        var fc = turf.featureCollection(P.map(function (p) { return turf.point([p.lng, p.lat]); }));
        var hull = turf.convex(fc);
        if (!hull) { setResult('Points do not form an area (all in a line).'); return; }
        var A = turf.area(hull); // m2, convex hull of the sites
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
          '<br><small>Area = convex hull of the sites. R&lt;1 clustered, R&asymp;1 random, R&gt;1 dispersed. ' +
          'Edge effects and the hull choice affect R.</small>');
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
          '<br>Within 500 m: ' + within(500) + '%, 1 km: ' + within(1000) + '%, 2 km: ' + within(2000) + '%' +
          '<br><small>Uses every visible line layer (including boundaries drawn as lines), so switch off ' +
          'non-river lines first.</small>');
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

    // ---- toolbar ----
    var Tools = L.Control.extend({
      options: { position: 'topleft' },
      onAdd: function () {
        var c = L.DomUtil.create('div', 'leaflet-bar bms-tools');
        L.DomEvent.disableClickPropagation(c);
        [
          ['swipe', 'Swipe', startSwipe, 'Compare two basemaps side by side'],
          ['line', 'Line', function () { startMode('line'); }, 'Measure distance'],
          ['area', 'Area', function () { startMode('area'); }, 'Measure area'],
          ['profile', 'Profile', function () { startMode('profile'); }, 'Elevation profile along a line'],
          ['elev', 'Elev', function () { startMode('elev'); }, 'Click the map for elevation'],
          ['analyze', 'Analyze', openAnalysis, 'Nearest-neighbour, distance to rivers, buffer and count']
        ].forEach(function (t) {
          var b = L.DomUtil.create('button', '', c);
          b.type = 'button';
          b.textContent = t[1];
          b.title = t[3];
          b.onclick = t[2];
          toolButtons[t[0]] = b;
        });
        return c;
      }
    });
    new Tools().addTo(map);

    console.log('[basemap-switcher] Basemaps, overlays and tools added');
  }

  // Start: find the map, then wait until it is visible and the browser is idle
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
