'use strict';
const HINT_COSTS = [50, 100, 200];
const known = value => typeof value === 'string' && value.trim() && !/^unknown(?:\s|$)/i.test(value);
function band(value, step, positive, negative) {
  const lo = Math.floor(Math.abs(value) / step) * step;
  return `${lo}–${Math.min(lo + step, positive === 'N' ? 90 : 180)}° ${value < 0 ? negative : positive}`;
}
// Hints derive only from the registered camera's geographic metadata, not guesses about the frame.
function buildHints(cam) {
  return [
    `Latitude: ${band(cam.lat, 15, 'N', 'S')}. Longitude hemisphere: ${cam.lon < 0 ? 'western' : 'eastern'}.`,
    known(cam.country) ? `Country or territory: ${cam.country}.` : `Longitude: ${band(cam.lon, 30, 'E', 'W')}.`,
    known(cam.state) && cam.state !== cam.country
      ? `Region: ${cam.state}.`
      : known(cam.city) && cam.city !== cam.country
        ? `Nearest catalog city: ${cam.city}.`
        : `Longitude: ${band(cam.lon, 10, 'E', 'W')}. Latitude: ${band(cam.lat, 5, 'N', 'S')}.`
  ];
}
function validGuess(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}
function haversineDistance(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const a = Math.sin((lat2-lat1)*rad/2)**2 + Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin((lon2-lon1)*rad/2)**2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
}
function calcPoints(distance) {
  if (!Number.isFinite(distance) || distance < 0) return 0;
  return Math.round(5000 * Math.exp(-Math.max(0, distance - 10) / 1800));
}
function normalizeSettings(input) {
  const num = (v, fallback, min, max) => {
    const n = Number.parseInt(v, 10);
    return Math.max(min, Math.min(max, Number.isFinite(n) ? n : fallback));
  };
  return {startingCredits:num(input?.startingCredits,500,0,2000), rounds:num(input?.rounds,5,1,10),
    roundSeconds:num(input?.roundSeconds,60,20,180)};
}
module.exports = { HINT_COSTS, buildHints, validGuess, haversineDistance, calcPoints, normalizeSettings };
