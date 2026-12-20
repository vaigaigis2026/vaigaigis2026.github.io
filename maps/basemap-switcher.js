/**
 * basemap-switcher.js
 * ---------------------------------------------------------------
 * Injected into every map plate from the atlas index.html.
 * Adds Esri World Imagery + a clean basemap switcher control
 * to whatever Leaflet map already exists in the plate.
 *
 * Works with the existing plates without modifying their source.
 * ---------------------------------------------------------------
 */
(function () {
  'use strict';

  // Prevent double-injection
  if (window.__VAIGAI_BASEMAP_SWITCHER__) return;
  window.__VAIGAI_BASEMAP_SWITCHER__ = true;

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
      // Leaflet stores maps internally; we can look for the map container
      var containers = document.querySelectorAll('.leaflet-container');
      if (containers.length > 0) {
        // Try to get the map object that Leaflet attached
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

  function addBasemapSwitcher(map) {
    // ---- Define the extra basemaps ----
    var esriImagery = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        maxZoom: 18,
        maxNativeZoom: 18
      }
    );

    var openTopo = L.tileLayer(
      'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      {
        attribution: 'Map data: © OpenStreetMap contributors, SRTM | Style: © OpenTopoMap (CC-BY-SA)',
        maxZoom: 17
      }
    );

    var cartoDark = L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
      {
        attribution: '© OpenStreetMap contributors © CARTO',
        maxZoom: 20,
        subdomains: 'abcd'
      }
    );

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

    // Build the control layers object
    var baseMaps = {
      'OpenStreetMap': existingBase || L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors',
        maxZoom: 19
      }),
      'Esri World Imagery': esriImagery,
      'OpenTopoMap': openTopo,
      'Carto Dark Matter': cartoDark
    };

    // If we found an existing OSM layer, keep it as the default
    // and make sure the control knows about it
    if (existingBase && !map.hasLayer(existingBase)) {
      // already on map
    }

    // Create the Leaflet Layers Control (top-right by default)
    var layersControl = L.control.layers(baseMaps, null, {
      position: 'topright',
      collapsed: true          // starts collapsed so it doesn't clutter the UI
    });

    layersControl.addTo(map);

    // Optional: expand it once so the user notices the new option
    // setTimeout(function () { layersControl.expand(); }, 800);

    console.log('[basemap-switcher] Added Esri World Imagery + extra basemaps');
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
