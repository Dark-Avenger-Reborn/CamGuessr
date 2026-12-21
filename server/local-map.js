'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const { PMTiles, TileType } = require('pmtiles');
const { layers, namedFlavor } = require('@protomaps/basemaps');

// Map data is provisioned separately; never commit the planet archive to Git.
const directory = path.resolve(process.env.LOCAL_MAP_DIR || path.join(__dirname, '../local-map'));
const archivePath = path.join(directory, 'world.pmtiles');
const assets = path.join(directory, 'assets');
const source = {
  getKey: () => archivePath,
  async getBytes(offset, length, signal) {
    if (signal?.aborted) throw Error('Request aborted');
    const file = await fs.open(archivePath, 'r');
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      return { data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + bytesRead) };
    } finally { await file.close(); }
  }
};
const archive = new PMTiles(source);
const flavor = {
  ...namedFlavor('dark'),
  background:'#182a3a', water:'#182a3a', earth:'#304252',
  boundaries:'#889eaa', country_label:'#e2e8ee', city_label:'#cbd6de',
  state_label:'#b1c1cd', subplace_label:'#acbac4', ocean_label:'#7894ab',
  city_label_halo:'#283a49', subplace_label_halo:'#283a49',
  state_label_halo:'#283a49', roads_label_major:'#b3c0c9',
  roads_label_minor:'#99acba', major:'#627789', highway:'#8193a1',
  major_casing_early:'#3a4e5f', highway_casing_early:'#3a4e5f',
  landcover:{grassland:'#394b4a', barren:'#42484d', urban_area:'#354554',
    farmland:'#3b4a46', glacier:'#536574', scrub:'#354943', forest:'#2f4743'}
};
// The v4 archive contains population/min_zoom, not v5's population_rank.
 // Use direct zoom-based sizes so countries and cities never get size zero.
const placeSizes = {
  places_country:['interpolate',['linear'],['zoom'],1,11,4,14,7,17],
  places_region:['interpolate',['linear'],['zoom'],3,10,7,14,10,16],
  places_locality:['interpolate',['linear'],['zoom'],2,10,6,12,10,15,15,19],
  places_subplace:['interpolate',['linear'],['zoom'],10,10,14,13,18,18]
};
const mapLayers = layers('protomaps', flavor, {lang:'en'}).filter(layer => layer.id !== 'pois').map(layer => {
  if (!placeSizes[layer.id]) return layer;
  const layout = {
    ...layer.layout,
    'text-field':['coalesce',['get','name:en'],['get','name'],''],
    'text-size':placeSizes[layer.id],
    'text-font':[layer.id === 'places_country' ? 'Noto Sans Medium' : 'Noto Sans Regular'],
    'symbol-sort-key':['coalesce',['get','min_zoom'],9]
  };
  // City labels are more readable without the decorative POI-style symbols.
  for (const key of Object.keys(layout)) if (key.startsWith('icon-')) delete layout[key];
  return {...layer, layout};
});

function installLocalMap(app) {
  const staticOptions = { index:false, redirect:false, maxAge:'7d' };
  app.use('/map-assets/fonts', express.static(path.join(assets,'fonts'), staticOptions));
  app.use('/map-assets/sprites', express.static(path.join(assets,'sprites'), staticOptions));

  async function getHeader() {
    // Check the required glyphs and sprite before advertising a complete map.
    await Promise.all([
      fs.access(archivePath),
      fs.access(path.join(assets,'fonts','Noto Sans Regular','0-255.pbf')),
      fs.access(path.join(assets,'sprites','v4','dark.json')),
      fs.access(path.join(assets,'sprites','v4','dark.png'))
    ]);
    const header = await archive.getHeader();
    if (header.tileType !== TileType.Mvt || header.minZoom !== 0) throw Error('Invalid local basemap');
    return header;
  }

  app.get('/api/map/status', async (_req,res) => {
    res.set('Cache-Control','no-store');
    try {
      const header = await getHeader();
      res.json({ available:true, maxZoom:header.maxZoom, provider:'local' });
    } catch (_) { res.json({ available:false, provider:'local' }); }
  });
  app.get('/api/map/style', async (_req,res) => {
    try {
      const header = await getHeader();
      res.set('Cache-Control','no-store').json({
        version:8,
        glyphs:'/map-assets/fonts/{fontstack}/{range}.pbf',
        sprite:'/map-assets/sprites/v4/dark',
        sources:{protomaps:{type:'vector',tiles:['/api/map/tiles/{z}/{x}/{y}.mvt'],minzoom:0,maxzoom:header.maxZoom}},
        layers:mapLayers
      });
    } catch (_) { res.status(503).json({error:'Local detailed map unavailable'}); }
  });
  app.get('/api/map/tiles/:z/:x/:y.mvt', async (req,res) => {
    const coords = [req.params.z, req.params.x, req.params.y];
    if (!coords.every(value => /^\d{1,8}$/.test(value))) return res.sendStatus(400);
    const [z,x,y] = coords.map(Number);
    if (z > 15 || x >= 2**z || y >= 2**z) return res.sendStatus(400);
    try {
      const header = await archive.getHeader();
      if (z > header.maxZoom || z < header.minZoom) return res.sendStatus(404);
      const tile = await archive.getZxy(z,x,y);
      res.set('Cache-Control','public, max-age=86400');
      if (!tile) return res.status(204).end();
      res.type('application/vnd.mapbox-vector-tile').send(Buffer.from(tile.data));
    } catch (_) { res.sendStatus(503); }
  });
}

module.exports = { installLocalMap };
