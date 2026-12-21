// ─────────────────────────────────────────────
// MAP.JS — Leaflet/OpenStreetMap + geo math
// ─────────────────────────────────────────────

const WorldMap = (() => {
  const MARKER_COLORS = ['#ffaa00', '#00aaff', '#ff44aa', '#aa00ff', '#00ffcc', '#ff8800', '#44ff00', '#ff0044'];

  let gameMap = null;
  let gameTileLayer = null;
  let gameGuessMarker = null;
  let gameClickHandler = null;

  let resultMap = null;
  let resultTileLayer = null;
  let resultLayerGroup = null;
  let resultContainerId = null;

  function ensureLeaflet() {
    if (!window.L) {
      throw new Error('Leaflet is not loaded. Add leaflet.js and leaflet.css to index.html.');
    }
  }

  let outlinesPromise;
  function addOutlineFallback(map) {
    const pane=map.createPane('outlinePane');
    pane.style.zIndex='150';
    if(!outlinesPromise)outlinesPromise=fetch('/api/world-outline').then(r=>{if(!r.ok)throw Error('Map unavailable');return r.json();});
    outlinesPromise.then(data=>{
      if(!map.getContainer().isConnected)return;
      // Natural Earth has rings that straddle the antimeridian. Unwrap each
      // polygon before Leaflet projection so it does not draw across the globe.
      const fixed={type:'FeatureCollection',features:data.features.filter(f=>f.properties?.name!=='Antarctica').map(f=>{
        const polygons=f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates;
        const unwrapped=polygons.flatMap(poly=>{
          const rings=poly.map(ring=>{let prev;return ring.map(([lon,lat])=>{if(prev!==undefined){while(lon-prev>180)lon-=360;while(lon-prev< -180)lon+=360;}prev=lon;return [lon,lat];});});
          const lons=rings[0].map(c=>c[0]),min=Math.min(...lons),max=Math.max(...lons);
          const shift=Math.floor(((min+max)/2+180)/360)*360;
          const centered=rings.map(r=>r.map(([lon,lat])=>[lon-shift,lat]));
          const copies=[centered];if(max-shift>180)copies.push(centered.map(r=>r.map(([lon,lat])=>[lon-360,lat])));if(min-shift< -180)copies.push(centered.map(r=>r.map(([lon,lat])=>[lon+360,lat])));return copies;
        });return {...f,geometry:{type:'MultiPolygon',coordinates:unwrapped}};
      })};
      if(map.attributionControl)map.attributionControl.addAttribution('Natural Earth');
      L.geoJSON(fixed,{pane:'outlinePane',style:{color:'#72899d',weight:0.8,fillColor:'#2c4658',fillOpacity:1},onEachFeature:(feature,layer)=>{
        const label=document.createElement('span');label.textContent=feature.properties?.name||'';layer.bindTooltip(label);
      }}).addTo(map);
    }).catch(()=>{});
  }

  function createTileLayer() {
      return L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 19,
      minZoom: 1,
      noWrap: true,
        subdomains: 'abcd',
        attribution: '&copy; OpenStreetMap contributors &copy; CARTO'
    });
  }

  function fitWorld(map, animate = false) {
    map.fitBounds([[-60, -180], [84, 180]], {
      padding: [8, 8],
      animate
    });
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function calcPoints(distKm) { return Number.isFinite(distKm) && distKm>=0 ? Math.round(5000*Math.exp(-Math.max(0,distKm-10)/1800)) : 0; }

  function initGameMap(containerId, onGuessSelected) {
    ensureLeaflet();
    const el = document.getElementById(containerId);
    if (!el) return;

    if (!gameMap) {
      gameMap = L.map(el, {
        worldCopyJump: false,
        zoomControl: true,
        minZoom: 1,
        maxZoom: 18
      });
      addOutlineFallback(gameMap);
      gameTileLayer = createTileLayer();
      gameTileLayer.addTo(gameMap);
      fitWorld(gameMap, false);
    }

    if (gameClickHandler) {
      gameMap.off('click', gameClickHandler);
    }

    gameClickHandler = (e) => {
      const { lat, lng } = e.latlng;
      const lon = ((lng + 180) % 360 + 360) % 360 - 180;
      if (typeof onGuessSelected === 'function' && onGuessSelected({lat,lon}) !== false) setGameGuess({lat,lon},false);
    };

    gameMap.on('click', gameClickHandler);
    setTimeout(() => gameMap.invalidateSize(), 0);
  }

  function setGameGuess(guess, recenter = false) {
    if (!gameMap || !guess) return;
    const ll = [guess.lat, guess.lon];

    if (!gameGuessMarker) {
      gameGuessMarker = L.circleMarker(ll, {
        radius: 7,
        color: '#00ff41',
        fillColor: '#00ff41',
        fillOpacity: 0.4,
        weight: 2
      }).addTo(gameMap);
    } else {
      gameGuessMarker.setLatLng(ll);
    }

    if (recenter) {
      const nextZoom = Math.max(gameMap.getZoom(), 3);
      gameMap.setView(ll, nextZoom, { animate: true });
    }
  }

  function clearGameGuess() {
    if (gameGuessMarker && gameMap) {
      gameMap.removeLayer(gameGuessMarker);
      gameGuessMarker = null;
    }
  }

  function prepareResultMap(containerId) {
    ensureLeaflet();
    const el = document.getElementById(containerId);
    if (!el) return null;

    if (resultMap && resultContainerId && resultContainerId !== containerId) {
      resultMap.remove();
      resultMap = null;
      resultTileLayer = null;
      resultLayerGroup = null;
    }

    if (!resultMap) {
      resultMap = L.map(el, {
        worldCopyJump: false,
        zoomControl: true,
        minZoom: 1,
        maxZoom: 18
      });
      addOutlineFallback(resultMap);
      resultTileLayer = createTileLayer();
      resultTileLayer.addTo(resultMap);
      resultContainerId = containerId;
    }

    if (!resultLayerGroup) {
      resultLayerGroup = L.layerGroup().addTo(resultMap);
    } else {
      resultLayerGroup.clearLayers();
    }

    setTimeout(() => resultMap.invalidateSize(), 0);
    return resultMap;
  }

  function addResultPoint(map, lat, lon, color, popupLabel) {
    const label=document.createElement('span');label.textContent=popupLabel||'';
    return L.circleMarker([lat, lon], {
      radius: 7,
      color,
      fillColor: color,
      fillOpacity: 0.35,
      weight: 2
    }).bindPopup(label).addTo(resultLayerGroup);
  }

  function colorFromKey(key) {
    const text = String(key || 'anon');
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash) + text.charCodeAt(i);
      hash |= 0;
    }
    const idx = Math.abs(hash) % MARKER_COLORS.length;
    return MARKER_COLORS[idx];
  }

  function drawResultMap(containerId, opts = {}) {
    const map = prepareResultMap(containerId);
    if (!map || !opts.actual) return;

    const boundsPoints = [];
    const actualMarker = addResultPoint(map, opts.actual.lat, opts.actual.lon, '#00ff41', 'ACTUAL LOCATION');
    boundsPoints.push(actualMarker.getLatLng());

    if (opts.results && Array.isArray(opts.results)) {
      opts.results.forEach((r, idx) => {
        if (!r.guess) return;
        const color = MARKER_COLORS[idx % MARKER_COLORS.length];
        const label = r.playerName ? `${r.playerName}` : `GUESS ${idx + 1}`;
        const marker = addResultPoint(map, r.guess.lat, r.guess.lon, color, label);
        boundsPoints.push(marker.getLatLng());

        L.polyline([
          [r.guess.lat, r.guess.lon],
          [opts.actual.lat, opts.actual.lon]
        ], {
          color,
          weight: 2,
          opacity: 0.5,
          dashArray: '5 6'
        }).addTo(resultLayerGroup);
      });
    } else if (opts.guess) {
      const marker = addResultPoint(map, opts.guess.lat, opts.guess.lon, '#ffaa00', 'YOUR GUESS');
      boundsPoints.push(marker.getLatLng());

      L.polyline([
        [opts.guess.lat, opts.guess.lon],
        [opts.actual.lat, opts.actual.lon]
      ], {
        color: '#ffaa00',
        weight: 2,
        opacity: 0.6,
        dashArray: '5 6'
      }).addTo(resultLayerGroup);
    }

    if (boundsPoints.length > 1) {
      map.fitBounds(L.latLngBounds(boundsPoints), { padding: [18, 18], animate: true });
    } else {
      map.setView([opts.actual.lat, opts.actual.lon], 5, { animate: true });
    }
  }

  function drawFinalSummaryMap(containerId, rounds = []) {
    const map = prepareResultMap(containerId);
    if (!map || !Array.isArray(rounds) || rounds.length === 0) return;

    const boundsPoints = [];

    rounds.forEach((roundInfo) => {
      if (!roundInfo || !roundInfo.actual) return;

      const actualLabel = `ROUND ${roundInfo.round} ACTUAL: ${roundInfo.actual.location || 'Unknown'}`;
      const actualMarker = addResultPoint(map, roundInfo.actual.lat, roundInfo.actual.lon, '#00ff41', actualLabel);
      boundsPoints.push(actualMarker.getLatLng());

      (roundInfo.guesses || []).forEach((entry) => {
        if (!entry || !entry.guess) return;
        const color = entry.playerId==='you'?'#ffaa00':colorFromKey(entry.playerId || entry.playerName);
        const distText = entry.dist !== null && entry.dist !== undefined ? `${entry.dist}km off` : 'No guess';
        const label = `R${roundInfo.round} ${entry.playerName}: ${distText}`;
        const marker = addResultPoint(map, entry.guess.lat, entry.guess.lon, color, label);
        boundsPoints.push(marker.getLatLng());

        L.polyline([
          [entry.guess.lat, entry.guess.lon],
          [roundInfo.actual.lat, roundInfo.actual.lon]
        ], {
          color,
          weight: 2,
          opacity: 0.45,
          dashArray: '4 7'
        }).addTo(resultLayerGroup);
      });
    });

    if (boundsPoints.length > 1) {
      map.fitBounds(L.latLngBounds(boundsPoints), { padding: [22, 22], animate: true });
    } else if (boundsPoints.length === 1) {
      map.setView(boundsPoints[0], 4, { animate: true });
    } else {
      fitWorld(map, true);
    }
  }

  function resetGameMapView() {
    if (!gameMap) return;
    fitWorld(gameMap, true);
    setTimeout(() => gameMap.invalidateSize(), 0);
  }

  function refreshGameMapSize() {
    if (!gameMap) return;
    setTimeout(() => gameMap.invalidateSize(), 0);
  }

  return {
    haversineKm,
    calcPoints,
    initGameMap,
    setGameGuess,
    clearGameGuess,
    resetGameMapView,
    refreshGameMapSize,
    drawResultMap,
    drawFinalSummaryMap
  };
})();
