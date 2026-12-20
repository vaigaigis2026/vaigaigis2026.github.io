/**
 * basemap-switcher.js
 * ---------------------------------------------------------------
 * Injected into every map plate from the atlas index.html.
 * Adds extra basemaps and analysis overlays to whatever Leaflet
 * map already exists in the plate. No API keys needed.
 *
 * Basemaps : OpenStreetMap (existing), Esri World Imagery,
 *            Sentinel-2 cloudless (EOX), OpenTopoMap,
 *            Esri Wayback snapshots (loaded at runtime)
 * Overlays : Hillshade (Esri), Geology (Macrostrat),
 *            Bathymetry/relief (GEBCO), LULC 50K (ISRO Bhuvan)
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

  // Bhuvan LULC 50K layer names are state specific (TN = Tamil Nadu).
  // The name below follows the pattern shown in Bhuvan's own docs
  // (e.g. "lulc:BR_LULC50K_1112") but is NOT verified for Tamil Nadu.
  // Check the exact name on Bhuvan's Thematic Services page.
  var BHUVAN_WMS_URL = 'https://bhuvan-vec2.nrsc.gov.in/bhuvan/wms';
  var BHUVAN_LULC_LAYER = 'lulc:TN_LULC50K_1112';

  // Esri Wayback: release catalogue (fetched at runtime) and tile URL.
  var WAYBACK_CONFIG_URL =
    'https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json';
  var WAYBACK_TILE_URL =
    'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{rel}/{z}/{y}/{x}';
  // One snapshot per year is offered (first release of each year below).
  var WAYBACK_YEARS = [2014, 2016, 2018, 2020, 2022];

  // Sentinel-2 cloudless has real detail only up to this zoom.
  var SENTINEL_MAX_ZOOM = 14;

  // ===============================================================

  function waitForMap(callback, attempts) {
    attempts = attempts || 0;
    if (attempts > 40) {
      console.warn('[basemap-switcher] No Leaflet map found after waiting');
      return;
    }

    // Most plates create a global `map` variable
    if (typeof map !== 'undefined' && map && map instanceof L.Map) {
      callback(map);
      return;
    }

    // Fallback: search for any Leaflet map instance
    if (typeof L !== 'undefined' && L.Map) {
      var containers = document.querySelectorAll('.leaflet-container');
      if (containers.length > 0) {
        for (var i = 0; i < containers.length; i++) {
          var el = containers[i];
          // Leaflet 1.x attaches the map instance to the container
          if (el._leaflet_id && L.Map._instances) {
            var instance = L.Map._instances[el._leaflet_id];
            if (instance) {
              callback(instance);
              return;
            }
          }
          // Alternative: some plates keep the map on window
          if (window.map && window.map.getContainer && window.map.getContainer() === el) {
            callback(window.map);
            return;
          }
        }
      }
    }

    setTimeout(function () {
      waitForMap(callback, attempts + 1);
    }, 150);
  }

  // Log one warning if a layer fails to load (wrong name, blocked, offline)
  function warnOnce(layer, label) {
    var warned = false;
    layer.on('tileerror', function () {
      if (warned) return;
      warned = true;
      console.warn('[basemap-switcher] Tiles failed to load for: ' + label +
        '. The layer name may be wrong, or the service may be blocked or offline.');
    });
  }

  function addBasemapSwitcher(map) {
    // ---------------- Basemaps (open, no API key) ----------------

    // Satellite imagery: mounds, crop marks, channels, land use
    var esriImagery = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        maxZoom: 18,
        maxNativeZoom: 18
      }
    );

    // Cloud-free Sentinel-2 mosaic (10 m): regional view, vegetation, dry channels
    var sentinel2 = L.tileLayer(
      'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg',
      {
        attribution: 'Sentinel-2 cloudless — https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2020)',
        maxZoom: 18,
        maxNativeZoom: SENTINEL_MAX_ZOOM
      }
    );

    // Topographic map with contours
    var openTopo = L.tileLayer(
      'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      {
        attribution: 'Map data: © OpenStreetMap contributors, SRTM | Style: © OpenTopoMap (CC-BY-SA)',
        maxZoom: 17
      }
    );

    // ---------------- Overlays ----------------

    // Shaded relief: reveals mounds, terraces, palaeochannels
    var hillshade = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Hillshade: Esri, USGS, NOAA',
        maxZoom: 18,
        maxNativeZoom: 15,
        opacity: 0.5
      }
    );

    // Geology (rock units): raw material sources, terrain context
    var geology = L.tileLayer(
      'https://tiles.macrostrat.org/carto/{z}/{x}/{y}.png',
      {
        attribution: 'Geology: Macrostrat (CC BY 4.0) and original map providers',
        maxZoom: 18,
        opacity: 0.6
      }
    );

    // Bathymetry / global relief: coasts, shelf, past shorelines
    var gebco = L.tileLayer.wms('https://wms.gebco.net/mapserv?', {
      layers: 'GEBCO_LATEST',
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      attribution: 'Bathymetry: GEBCO',
      opacity: 0.6
    });

    // Land use / land cover 1:50,000 from ISRO Bhuvan (state specific)
    var bhuvanLulc = L.tileLayer.wms(BHUVAN_WMS_URL, {
      layers: BHUVAN_LULC_LAYER,
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      attribution: 'LULC 50K: Bhuvan, ISRO/NRSC',
      opacity: 0.7
    });

    warnOnce(gebco, 'GEBCO bathymetry');
    warnOnce(bhuvanLulc, 'Bhuvan LULC (' + BHUVAN_LULC_LAYER + ')');
    warnOnce(geology, 'Macrostrat geology');

    // Try to detect the existing base layer (usually OSM)
    var existingBase = null;
    map.eachLayer(function (layer) {
      if (layer instanceof L.TileLayer && !existingBase) {
        // Prefer the first tile layer that looks like a basemap
        var url = layer._url || '';
        if (url.indexOf('openstreetmap') > -1 || url.indexOf('tile') > -1) {
          existingBase = layer;
        }
      }
    });

    var baseMaps = {
      'OpenStreetMap': existingBase || L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors',
        maxZoom: 19
      }),
      'Esri World Imagery': esriImagery,
      'Sentinel-2 cloudless': sentinel2,
      'OpenTopoMap': openTopo
    };

    var overlays = {
      'Hillshade (relief)': hillshade,
      'Geology (Macrostrat)': geology,
      'Bathymetry (GEBCO)': gebco,
      'Land use 50K (Bhuvan)': bhuvanLulc
    };

    // Create the Leaflet Layers Control (top-right by default)
    var layersControl = L.control.layers(baseMaps, overlays, {
      position: 'topright',
      collapsed: true          // starts collapsed so it doesn't clutter the UI
    });

    layersControl.addTo(map);

    // ---------------- Esri Wayback (historical imagery) ----------------
    // Release dates are MAP PUBLICATION dates, not image capture dates.
    function waybackLayer(rel) {
      var layer = L.tileLayer(WAYBACK_TILE_URL.replace('{rel}', rel), {
        attribution: 'Tiles © Esri World Imagery Wayback — Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        maxZoom: 18,
        maxNativeZoom: 18
      });
      warnOnce(layer, 'Wayback release ' + rel);
      return layer;
    }

    function addWayback() {
      if (typeof fetch !== 'function') return;
      fetch(WAYBACK_CONFIG_URL)
        .then(function (r) { return r.json(); })
        .then(function (cfg) {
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
              if (items[i].date.slice(0, 4) === String(year)) {
                chosen.push(items[i]);
                break;
              }
            }
          });
          chosen.push(items[items.length - 1]); // newest release

          var seen = {};
          chosen.forEach(function (it) {
            if (seen[it.rel]) return;
            seen[it.rel] = true;
            layersControl.addBaseLayer(waybackLayer(it.rel), 'Wayback ' + it.date);
          });
        })
        .catch(function (err) {
          console.warn('[basemap-switcher] Wayback catalogue not loaded, using one fixed release.', err);
          // Release 56102 = World Imagery (Wayback 2023-12-07)
          layersControl.addBaseLayer(waybackLayer(56102), 'Wayback 2023-12-07');
        });
    }
    addWayback();

    // ---------------- Fix for blurry Sentinel-2 when zoomed in ----------------
    // Past SENTINEL_MAX_ZOOM Leaflet only stretches the pixels, so hand over
    // to Esri World Imagery and show a short notice.
    var notice = null;

    function showNotice(text) {
      if (!notice) {
        notice = document.createElement('div');
        notice.style.cssText =
          'position:absolute;left:50%;bottom:28px;transform:translateX(-50%);' +
          'z-index:1000;background:rgba(0,0,0,0.75);color:#fff;' +
          'font:12px/1.4 sans-serif;padding:6px 12px;border-radius:4px;' +
          'pointer-events:none;transition:opacity .4s;opacity:0;';
        map.getContainer().appendChild(notice);
      }
      notice.textContent = text;
      notice.style.opacity = '1';
      clearTimeout(notice._timer);
      notice._timer = setTimeout(function () {
        notice.style.opacity = '0';
      }, 4000);
    }

    function handOffIfTooZoomed() {
      if (map.hasLayer(sentinel2) && map.getZoom() > SENTINEL_MAX_ZOOM) {
        map.removeLayer(sentinel2);
        map.addLayer(esriImagery);
        showNotice('Sentinel-2 is 10 m resolution. Switched to Esri World Imagery for closer zoom.');
      }
    }

    map.on('zoomend', handOffIfTooZoomed);
    map.on('baselayerchange', handOffIfTooZoomed);

    console.log('[basemap-switcher] Basemaps and overlays added');
  }

  // Start
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      waitForMap(addBasemapSwitcher);
    });
  } else {
    waitForMap(addBasemapSwitcher);
  }
})();
