const root = typeof globalThis !== 'undefined' ? globalThis : self;
var requestFrame = root.requestAnimationFrame || function (fn) { return root.setTimeout(fn, 16); };
var cancelFrame = root.cancelAnimationFrame || root.clearTimeout;
var EARTH_CIRCUMFERENCE = 40075016.6856; // meters, WGS84 equator, for fill-extrusion's meters-to-pixels
export function vectorError(message) {
  return new Error('microMap.vector: ' + message);
}

function finite(value, fallback) {
  value = +value;
  return isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function positiveInteger(value, fallback, max) {
  value = Math.floor(finite(value, fallback));
  return clamp(value, 1, max || 0x7fffffff);
}

function nonNegativeInteger(value, fallback, max) {
  value = Math.floor(finite(value, fallback));
  return clamp(value, 0, max == null ? 0x7fffffff : max);
}
function worldY(latitude) {
  var lat = clamp(finite(latitude, 0), -85.05112878, 85.05112878) * Math.PI / 180;
  return (1 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / Math.PI) / 2;
}

function worldX(longitude) {
  return (finite(longitude, 0) + 180) / 360;
}
var PATH_BUDGET_MS = 6;
var clock = root.performance && typeof root.performance.now === 'function' ? root.performance : Date;

function now() {
  return clock.now();
}

// Screen-space draw tolerance: up to 4px in overviews and a sub-pixel
// 0.3px from z12 on. It is quantized to half octaves of the tile scale,
// so a cached path changes detail a few times per zoom level at most.
function lodFor(scale, zoom) {
  var tolerance = Math.max(0.3, clamp((12 - zoom) * 0.8, 0, 4)) / scale;
  return tolerance >= 0.5 ? Math.round(Math.log(tolerance) / Math.LN2 * 2) : -99;
}

function lodTolerance(lod) {
  return lod === -99 ? 0 : Math.pow(2, lod / 2);
}

export { root, own, positiveInteger, clamp, finite, now, worldX, worldY, nonNegativeInteger, EARTH_CIRCUMFERENCE, lodFor, PATH_BUDGET_MS, lodTolerance, requestFrame, cancelFrame };
