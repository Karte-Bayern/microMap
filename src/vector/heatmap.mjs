import { compileExpression, parseColor } from './expressions.mjs';
import { root } from './util.mjs';

// MapLibre's default heatmap colour ramp.
var DEFAULT_HEATMAP_COLOR = ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0, 0, 255, 0)', 0.1, 'royalblue', 0.3, 'cyan', 0.5, 'lime', 0.7, 'yellow', 1, 'red'];
var defaultHeatmapNode = null;

// heatmap-color as 256 RGBA entries by density, per layer version and zoom.
function heatmapRamp(layer, zoom) {
  var node = layer.props['heatmap-color'] || defaultHeatmapNode ||
    (defaultHeatmapNode = compileExpression(DEFAULT_HEATMAP_COLOR, 0, Object.create(null)));
  var key = layer.version + '|' + (node.zoom ? Math.round(zoom * 10) : 0);
  if (layer._ramp && layer._rampKey === key && layer._rampNode === node) return layer._ramp;
  var ramp = new Uint8ClampedArray(1024);
  var context = { zoom: zoom, feature: null, heatmapDensity: 0 };
  for (var i = 0; i < 256; i++) {
    context.heatmapDensity = i / 255;
    var color = null;
    try { color = parseColor(node.fn(context)); } catch (error) {}
    color = color || [0, 0, 0, 0];
    ramp[4 * i] = color[0];
    ramp[4 * i + 1] = color[1];
    ramp[4 * i + 2] = color[2];
    ramp[4 * i + 3] = color[3] * 255;
  }
  layer._ramp = ramp;
  layer._rampKey = key;
  layer._rampNode = node;
  return ramp;
}

// One point of MapLibre's heatmap kernel as additive alpha:
// weight x intensity x exp(-4.5 t^2) / sqrt(2 pi) at t = distance / radius.
var kernelSprites = new Map();

function kernelSprite(radius, strength) {
  var r = Math.max(1, Math.round(radius));
  var level = Math.round(strength * 100) / 100;
  var key = r + '|' + level;
  var sprite = kernelSprites.get(key);
  if (sprite) {
    kernelSprites.delete(key);
    kernelSprites.set(key, sprite);
    return sprite;
  }
  sprite = root.document.createElement('canvas');
  sprite.width = sprite.height = 2 * r + 1;
  var draw = sprite.getContext('2d', { willReadFrequently: true });
  if (draw && typeof draw.createRadialGradient === 'function') {
    var gradient = draw.createRadialGradient(r + 0.5, r + 0.5, 0, r + 0.5, r + 0.5, r);
    // The kernel ends at the radius: the last stop is fully transparent,
    // or the gradient's padding would fill the sprite's corners.
    for (var stop = 0; stop <= 10; stop++) {
      var t = stop / 10;
      var alpha = stop === 10 ? 0 : Math.min(1, level * 0.3989422804 * Math.exp(-4.5 * t * t));
      gradient.addColorStop(t, 'rgba(255,255,255,' + alpha.toFixed(4) + ')');
    }
    draw.fillStyle = gradient;
    draw.fillRect(0, 0, 2 * r + 1, 2 * r + 1);
  }
  kernelSprites.set(key, sprite);
  if (kernelSprites.size > 64) kernelSprites.delete(kernelSprites.keys().next().value);
  return sprite;
}

export { kernelSprite, heatmapRamp };
