'use strict';
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');
const { validGuess, buildHints } = require('./rules');
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const catalogPath = path.join(__dirname, '../data/camera-catalog.json');
const providerHosts = {nyctmc:'webcams.nyctmc.org',on511:'511on.ca',ab511:'511.alberta.ca'};
function loadCatalog(windyKey, file = catalogPath) {
  const rows = JSON.parse(fs.readFileSync(file,'utf8')).cameras;
  const seen = new Set();
  return rows.filter(c => {
    if (!c.id || seen.has(c.id) || !validGuess(c.lat,c.lon) || !c.imgUrl) return false;
    if (c.provider === 'windy') {
      if (!windyKey || !/^\/api\/windy\/snapshot\/\d+$/.test(c.imgUrl)) return false;
    } else {
      try { const u = new URL(c.imgUrl); if (u.protocol !== 'https:' || u.hostname !== providerHosts[c.provider]) return false; }
      catch { return false; }
    }
    seen.add(c.id); return true;
  }).map(c => ({...c, clues:buildHints(c)}));
}
function frameType(buffer) {
  if (buffer.length < 32) return null;
  if (buffer[0]===0xff && buffer[1]===0xd8 && buffer[buffer.length-2]===0xff && buffer[buffer.length-1]===0xd9) return 'image/jpeg';
  if (buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && buffer.includes(Buffer.from('IEND'))) return 'image/png';
  if (buffer.toString('ascii',0,4)==='RIFF' && buffer.toString('ascii',8,12)==='WEBP') return 'image/webp';
  return null;
}
function createFrameLoader(windyKey, get=fetch) {
  const cache = new Map(), pending = new Map(), failures = new Map();
  async function read(cam) {
    const signal = AbortSignal.timeout(6500);
    let url = cam.imgUrl;
    let source = 'Current provider snapshot';
    let sourceUrl = cam.imgUrl;
    if (cam.provider === 'windy') {
      const id = cam.imgUrl.split('/').pop();
      const response = await get(`https://api.windy.com/webcams/api/v3/webcams?webcamIds=${id}&include=images,urls`, {headers:{'x-windy-api-key':windyKey},signal,size:1024*1024});
      if (!response.ok) throw Error('Camera metadata unavailable');
      const webcam = (await response.json()).webcams?.find(w => String(w.webcamId) === id);
      url = webcam?.images?.current?.preview || webcam?.images?.daylight?.preview;
      if (!webcam?.images?.current?.preview) source = 'Provider daylight snapshot';
      sourceUrl = webcam?.urls?.detail || null;
      if (!url || new URL(url).protocol !== 'https:') throw Error('Snapshot unavailable');
    }
    const response = await get(url,{signal,size:MAX_FRAME_BYTES,redirect:'error',headers:{Accept:'image/jpeg,image/png,image/webp','User-Agent':'CamGuessr/4.0'}});
    if (!response.ok || !/^image\//i.test(response.headers.get('content-type') || '')) throw Error('Camera unavailable');
    const buffer = await response.buffer();
    if(buffer.length>MAX_FRAME_BYTES) throw Error("Frame too large");
    const type = frameType(buffer);
    if (!type) throw Error('Invalid image');
    if(sourceUrl){try{if(new URL(sourceUrl).protocol!=='https:')sourceUrl=null;}catch{sourceUrl=null;}}
    return {buffer,type,source,sourceUrl};
  }
  return async cam => {
    const now = Date.now();
    if (cache.get(cam.id)?.expires > now) return cache.get(cam.id).frame;
    if (failures.get(cam.id) > now) return null;
    if (pending.has(cam.id)) return pending.get(cam.id);
    if (pending.size >= 12) return null;
    const job = read(cam).then(frame => {
      cache.set(cam.id,{frame,expires:Date.now()+90000});
      while(cache.size>32) cache.delete(cache.keys().next().value);
      return frame;
    }).catch(() => { failures.set(cam.id,Date.now()+120000); return null; }).finally(()=>pending.delete(cam.id));
    pending.set(cam.id,job); return job;
  };
}
// Shuffle before ordering, then prefer countries and providers not already shown.
function candidatesFor(pool, used, recent) {
  const countries = new Set(used.map(c=>c.country));
  const providers = new Set(used.map(c=>c.provider));
  const ids = new Set(used.map(c=>c.id));
  const eligible = pool.filter(c=>!ids.has(c.id)).map(c=>({c,weight:Math.random() + (countries.has(c.country)?0:4) + (providers.has(c.provider)?0:1) + (recent.has(c.id)?0:2)}));
  const ordered=eligible.sort((a,b)=>b.weight-a.weight).map(v=>v.c);
  // If one provider is temporarily down, sample alternatives rather than burning
  // every retry on the largest provider. Retain highest-ranked camera first.
  const first=ordered.slice(0,2);
  const fallback=ordered.find(c=>!first.some(f=>f.provider===c.provider));
  return [...first,...(fallback?[fallback]:[]),...ordered.filter(c=>!first.includes(c)&&c!==fallback)];

}
module.exports = {loadCatalog, createFrameLoader, candidatesFor, frameType};
