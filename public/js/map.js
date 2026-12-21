// ─────────────────────────────────────────────
// MAP.JS — Leaflet/OpenStreetMap + geo math
// ─────────────────────────────────────────────

const WorldMap = (() => {
  const MARKER_COLORS = ['#ffaa00', '#00aaff', '#ff44aa', '#aa00ff', '#00ffcc', '#ff8800', '#44ff00', '#ff0044'];

  let gameMap = null;
  let gameGuessMarker = null;
  let gameClickHandler = null;

  let resultMap = null;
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
    if(!outlinesPromise)outlinesPromise=fetch('/api/world-outline').then(r=>{if(!r.ok)throw Error('Map unavailable');return r.json();}).catch(error=>{outlinesPromise=null;throw error;});
    let removed=false;
    map.once('unload',()=>{removed=true;});
    outlinesPromise.then(data=>{
      if(removed || !map.getContainer().isConnected)return;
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
      if(map.attributionControl && !map.getContainer().classList.contains('detailed-map-ready'))map.attributionControl.addAttribution('Natural Earth');
      L.geoJSON(fixed,{pane:'outlinePane',style:{color:'#55788b',weight:0.8,fillColor:'#253b4c',fillOpacity:1},onEachFeature:(feature,layer)=>{
        const label=document.createElement('span');label.textContent=feature.properties?.name||'';layer.bindTooltip(label);
      }}).addTo(map);
    }).catch(()=>{});
  }

  const MAP_STYLE = '/api/map/style';
  const MAP_CREDIT = '<a href="https://protomaps.com/" target="_blank" rel="noopener">Protomaps</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>';

  // The locally hosted country outline is independent of the vector service.
  // Keep it visible until the detailed map has rendered, including on browsers
  // without WebGL. Never replace it with a blank/error canvas.
  function addBasemap(map) {
    map.attributionControl?.setPrefix(false);
    addOutlineFallback(map);
    const outlinePane = map.getPane('outlinePane');
    const pane = map.createPane('detailedMapPane');
    pane.style.zIndex = '200';
    pane.style.opacity = '0';
    pane.style.pointerEvents = 'none';
    let current = null, timeout = null, removed = false, credited = false, ready = false, resizeGeneration = 0, starting = false;
    const status = L.control({position:'topleft'});
    let button;
    status.onAdd = () => {
      button = L.DomUtil.create('button', 'basemap-status');
      button.type = 'button';
      L.DomEvent.disableClickPropagation(button);
      L.DomEvent.on(button, 'click', () => start());
      return button;
    };
    status.addTo(map);
    function showStatus(text, retry=false) {
      button.hidden = false;
      button.disabled = !retry;
      button.textContent = text;
      button.title = retry ? 'Retry loading detailed streets and place names' : text;
    }
    function showOutline() {
      pane.style.opacity = '0';
      outlinePane.style.visibility = 'visible';
      map.getContainer().classList.remove('detailed-map-ready');
      if (credited) {
        map.attributionControl?.removeAttribution(MAP_CREDIT);
        map.attributionControl?.addAttribution('Natural Earth');
        credited = false;
      }
    }
    function showDetail() {
      outlinePane.style.visibility = 'hidden';
      map.getContainer().classList.add('detailed-map-ready');
      pane.style.opacity = '1';
      if (!credited) {
        map.attributionControl?.removeAttribution('Natural Earth');
        map.attributionControl?.addAttribution(MAP_CREDIT);
        credited = true;
      }
      button.hidden = true;
    }
    function dropLayer() {
      clearTimeout(timeout);
      ready = false;
      resizeGeneration++;
      showOutline();
      const layer = current;
      current = null;
      if(layer && map.hasLayer(layer)) {
        try { map.removeLayer(layer); } catch (error) { console.warn('Map layer cleanup:', error); }
      }
    }
    function fallback(layer) {
      if (removed || layer !== current) return;
      dropLayer();
      showStatus('Outline map · retry', true);
    }
    async function start() {
      if (removed || current || starting) return;
      if (!window.maplibregl || typeof L.maplibreGL !== 'function') {
        showStatus('Country outline map');
        return;
      }
      // Avoid creating a MapLibre layer on devices without a working WebGL2 context.
      let gl;
      try { gl = document.createElement('canvas').getContext('webgl2'); } catch (_) {}
      if (!gl) { showStatus('Country outline map'); return; }
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      showStatus('Loading detailed map…');
      starting = true;
      let style;
      try {
        const response = await fetch(MAP_STYLE, { cache:'no-store' });
        if (!response.ok) throw Error('Local map not provisioned');
        style = await response.json();
        // All vector tiles, glyphs, and sprites are same-origin.
        style.glyphs = location.origin + style.glyphs;
        style.sprite = location.origin + style.sprite;
        for (const source of Object.values(style.sources)) source.tiles = source.tiles.map(url => location.origin + url);
      } catch (_) {
        if (!removed) showStatus('Outline map · retry', true);
        return;
      } finally { starting = false; }
      if (removed) return;
      const layer = L.maplibreGL({style, pane:'detailedMapPane',
        interactive:false, attributionControl:false, renderWorldCopies:false, minZoom:-1, maxPitch:0, padding:0});
      // If WebGL initialization throws partway through onAdd, Leaflet must
      // still be able to detach this layer and its event handlers safely.
      const remove = layer.onRemove;
      layer.onRemove = function(owner) {
        if (this.getMaplibreMap()) remove.call(this, owner);
        else this.getContainer()?.remove();
      };
      current = layer;
      try {
        layer.addTo(map);
        const vector = layer.getMaplibreMap();
        // The vector canvas may still be the preview's dimensions for a frame.
        // Switch to the instant local outline during layout changes, then reveal
        // the resized detailed map once its renderer has finished loading tiles.
        let pendingIdle = null;
        layer.on('remove', () => {
          map.off('resize', resizeVector);
          if (pendingIdle) vector.off('idle', pendingIdle);
        });
        function resizeVector() {
          const generation = ++resizeGeneration;
          if (ready) {
            showOutline();
            showStatus('Loading detailed map…');
          }
          if (pendingIdle) {
            vector.off('idle', pendingIdle);
            pendingIdle = null;
          }
          requestAnimationFrame(() => {
            if (removed || current !== layer || generation !== resizeGeneration) return;
            const size = map.getSize();
            if (!size.x || !size.y) return;
            const container = layer.getContainer();
            container.style.width = size.x + 'px';
            container.style.height = size.y + 'px';
            L.DomUtil.setPosition(container,map.containerPointToLayerPoint([0,0]));
            if (ready) {
              pendingIdle = () => {
                pendingIdle = null;
                if (!removed && current === layer && generation === resizeGeneration) showDetail();
              };
              vector.once('idle', pendingIdle);
            }
            vector.resize();
            const center=map.getCenter();
            vector.jumpTo({center:[center.lng,center.lat],zoom:map.getZoom()-1});
            vector.triggerRepaint();
          });
        }
        map.on('resize', resizeVector);
        resizeVector();
        timeout = setTimeout(() => fallback(layer), 18000);
        let errors = [];
        vector.on('error', () => {
          const now = Date.now();
          errors = errors.filter(t => now-t < 5000);
          errors.push(now);
          if (!ready || errors.length >= 3) setTimeout(() => fallback(layer),0);
        });
        vector.on('webglcontextlost', () => setTimeout(() => fallback(layer),0));
        vector.once('load', () => {
          if (removed || layer !== current) return;
          clearTimeout(timeout);
          ready = true;
          showDetail();
        });
      } catch (error) { console.warn('Detailed map unavailable:', error); fallback(layer); }
    }
    showStatus('Country outline map');
    map.once('unload', () => { removed=true; clearTimeout(timeout); current=null; });
    map.whenReady(start);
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
        minZoom: 0,
        zoomSnap: 0.25,
        maxBounds: [[-85.05112878,-180],[85.05112878,180]],
        maxBoundsViscosity: 1,
        zoomAnimation: false,
        maxZoom: 18
      });
      fitWorld(gameMap, false);
      addBasemap(gameMap);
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
        color: '#5de2a7',
        fillColor: '#5de2a7',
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
      resultLayerGroup = null;
    }

    if (!resultMap) {
      resultMap = L.map(el, {
        worldCopyJump: false,
        zoomControl: true,
        minZoom: 0,
        zoomSnap: 0.25,
        maxBounds: [[-85.05112878,-180],[85.05112878,180]],
        maxBoundsViscosity: 1,
        zoomAnimation: false,
        maxZoom: 18
      });
      addBasemap(resultMap);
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
    const actualMarker = addResultPoint(map, opts.actual.lat, opts.actual.lon, '#5de2a7', 'ACTUAL LOCATION');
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
      const actualMarker = addResultPoint(map, roundInfo.actual.lat, roundInfo.actual.lon, '#5de2a7', actualLabel);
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
    const overview=gameMap.getZoom()<=gameMap.getBoundsZoom([[-60,-180],[84,180]])+0.01;
    // Read the changed layout synchronously, so country geometry matches the
    // expanded viewport before the next paint. The detailed layer catches up.
    if (!gameMap.getContainer().offsetWidth || !gameMap.getContainer().offsetHeight) return;
    gameMap.invalidateSize({pan:true,animate:false,debounceMoveend:true});
    if(overview) fitWorld(gameMap,false);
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
