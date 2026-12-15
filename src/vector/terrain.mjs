import { clamp, finite } from './util.mjs';
import { parseColor } from './expressions.mjs';

// MapLibre's standard hillshade (as in version 6) over RGBA-encoded
// elevation, in place:
// Sobel slopes with its zoom-dependent exaggeration, then shadow,
// highlight and accent colours by slope and aspect (premultiplied mixing
// as in its shader, stored unpremultiplied). `encoding` is
// [red, green, blue, base]; settings hold direction (degrees from north),
// exaggeration (0-1) and shadow/highlight/accent as [r, g, b, a].
function shadeDEM(data, size, z, tileY, encoding, settings, prepared) {
  var intensity = settings.exaggeration;
  if (intensity <= 0) {
    for (var clear = 3; clear < data.length; clear += 4) data[clear] = 0;
    return data;
  }
  if (prepared && prepared.ready) return shadePreparedDEM(data, prepared, settings);
  var elevation = new Float32Array(size * size);
  var missing = false;
  for (var i = 0; i < elevation.length; i++) {
    if (data[4 * i + 3] === 0) { elevation[i] = NaN; missing = true; }
    else elevation[i] = data[4 * i] * encoding[0] + data[4 * i + 1] * encoding[1] + data[4 * i + 2] * encoding[2] - encoding[3];
  }
  var factor = z < 2 ? 0.4 : z < 4.5 ? 0.35 : 0.3;
  var exaggerate = z < 15 ? (z - 15) * factor : 0;
  // As MapLibre 6: slopes per tile pixel, scaled by the tile size.
  var divisor = Math.pow(2, exaggerate + (28.2562 - z)) / size;
  var azimuth = settings.direction * Math.PI / 180 + Math.PI;
  var base = 1.875 - intensity * 1.75;
  var maxValue = 0.5 * Math.PI;
  var powerRange = Math.pow(base, maxValue) - 1;
  var strength = clamp(intensity * 2, 0, 1);
  var shadow = settings.shadow;
  var highlight = settings.highlight;
  var accent = settings.accent;
  var count = Math.pow(2, z);
  for (var row = 0; row < size; row++) {
    var latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * (tileY + (row + 0.5) / size) / count)));
    var scaleFactor = Math.cos(latitude);
    var up = Math.max(0, row - 1) * size;
    var mid = row * size;
    var down = Math.min(size - 1, row + 1) * size;
    // At the tile edge the neighbour is missing: a one-sided difference
    // spans one pixel instead of two, so it counts double. Otherwise the
    // edge would show as a light seam.
    var rowWeight = row === 0 || row === size - 1 ? 2 : 1;
    for (var column = 0; column < size; column++) {
      var center = elevation[mid + column];
      if (!isFinite(center)) continue;
      var left = Math.max(0, column - 1);
      var right = Math.min(size - 1, column + 1);
      var columnWeight = column === 0 || column === size - 1 ? 2 : 1;
      var a = elevation[up + left], b = elevation[up + column], c = elevation[up + right];
      var d = elevation[mid + left], f = elevation[mid + right];
      var g = elevation[down + left], h = elevation[down + column], k = elevation[down + right];
      // Missing DEM samples are not sea-level/deep trenches. Preserve
      // holes and extend the valid centre into missing neighbours.
      if (missing) {
        a = finite(a, center); b = finite(b, center); c = finite(c, center);
        d = finite(d, center); f = finite(f, center);
        g = finite(g, center); h = finite(h, center); k = finite(k, center);
      }
      // MapLibre stores these in a texture, which limits them to ±4.
      var dx = clamp(((c + f + f + k) - (a + d + d + g)) * columnWeight / divisor, -4, 4) / scaleFactor;
      var dy = clamp(((g + h + h + k) - (a + b + b + c)) * rowWeight / divisor, -4, 4) / scaleFactor;
      var slope = Math.atan(0.625 * Math.sqrt(dx * dx + dy * dy));
      var aspect = dx !== 0 ? Math.atan2(dy, -dx) : Math.PI / 2 * (dy > 0 ? 1 : -1);
      var scaled = intensity !== 0.5 ? ((Math.pow(base, slope) - 1) / powerRange) * maxValue : slope;
      var accentWeight = (1 - Math.cos(scaled)) * strength;
      var lit = Math.abs((((aspect + azimuth) / Math.PI + 0.5) % 2 + 2) % 2 - 1);
      var weight = Math.sin(scaled) * strength;
      if (prepared) {
        var sample = mid + column;
        prepared.aspect[sample] = aspect;
        prepared.weight[sample] = weight;
        prepared.accentWeight[sample] = accentWeight;
      }
      var shadeAlpha = (shadow[3] + (highlight[3] - shadow[3]) * lit) * weight;
      var outA = accent[3] * accentWeight * (1 - shadeAlpha) + shadeAlpha;
      var o = 4 * (mid + column);
      if (outA <= 0) { data[o + 3] = 0; continue; }
      for (var channel = 0; channel < 3; channel++) {
        var shaded = (shadow[channel] * shadow[3] + (highlight[channel] * highlight[3] - shadow[channel] * shadow[3]) * lit) * weight;
        data[o + channel] = clamp((accent[channel] * accent[3] * accentWeight * (1 - shadeAlpha) + shaded) / outA, 0, 255);
      }
      data[o + 3] = clamp(outA * 255, 0, 255);
    }
  }
  if (prepared) prepared.ready = true;
  return data;
}

// Only illumination and colours change when a viewport-anchored light
// turns. Float64 retains the original shader's arithmetic at byte-rounding
// boundaries; Float32 changes a few visible colour values.
function shadePreparedDEM(data, prepared, settings) {
  var azimuth = settings.direction * Math.PI / 180 + Math.PI;
  var shadow = settings.shadow;
  var highlight = settings.highlight;
  var accent = settings.accent;
  for (var i = 0; i < prepared.aspect.length; i++) {
    var aspect = prepared.aspect[i];
    if (!isFinite(aspect)) continue;
    var weight = prepared.weight[i];
    var accentWeight = prepared.accentWeight[i];
    var lit = Math.abs((((aspect + azimuth) / Math.PI + 0.5) % 2 + 2) % 2 - 1);
    var shadeAlpha = (shadow[3] + (highlight[3] - shadow[3]) * lit) * weight;
    var outA = accent[3] * accentWeight * (1 - shadeAlpha) + shadeAlpha;
    var o = 4 * i;
    if (outA <= 0) { data[o + 3] = 0; continue; }
    for (var channel = 0; channel < 3; channel++) {
      var shaded = (shadow[channel] * shadow[3] + (highlight[channel] * highlight[3] - shadow[channel] * shadow[3]) * lit) * weight;
      data[o + channel] = clamp((accent[channel] * accent[3] * accentWeight * (1 - shadeAlpha) + shaded) / outA, 0, 255);
    }
    data[o + 3] = clamp(outA * 255, 0, 255);
  }
  return data;
}

// color-relief-color as MapLibre samples it: the colours at the stops of
// an `interpolate` over ['elevation'], blended linearly between them and
// held beyond the ends; a `step` keeps its hard edges. Colours are
// premultiplied [r, g, b, a] (0-255, alpha 0-1).
function reliefStops(layer) {
  var node = layer.props['color-relief-color'];
  if (layer._relief && layer._reliefNode === node && layer._reliefVersion === layer.version) return layer._relief;
  var elevations = [];
  var curve = node && node.curve;
  if (curve && curve.input.props.indexOf('$elevation') >= 0) {
    for (var i = 0; i < curve.stops.length; i++) {
      if (curve.step) elevations.push(curve.stops[i] - 1e-3);
      elevations.push(curve.stops[i]);
    }
  } else if (node) elevations.push(0);
  var context = { zoom: 0, feature: null, elevation: 0 };
  var colors = [];
  for (var e = 0; e < elevations.length; e++) {
    context.elevation = elevations[e];
    var color = null;
    try { color = parseColor(node.fn(context)); } catch (error) {}
    color = color || [0, 0, 0, 0];
    colors.push(color[0] * color[3], color[1] * color[3], color[2] * color[3], color[3]);
  }
  // MapLibre draws nothing without colours.
  if (!elevations.length) { elevations.push(0); colors.push(0, 0, 0, 0); }
  var relief = { stops: elevations, colors: colors, key: elevations.join(',') + '|' + colors.join(',') };
  layer._relief = relief;
  layer._reliefNode = node;
  layer._reliefVersion = layer.version;
  return relief;
}

// Colours RGBA-encoded elevation in place by relief stops (see above).
function reliefDEM(data, encoding, relief) {
  var stops = relief.stops;
  var colors = relief.colors;
  var last = stops.length - 1;
  for (var o = 0; o < data.length; o += 4) {
    if (data[o + 3] === 0) continue;
    var elevation = data[o] * encoding[0] + data[o + 1] * encoding[1] + data[o + 2] * encoding[2] - encoding[3];
    var low = 0;
    var high = 0;
    if (elevation >= stops[last]) low = high = last;
    else if (elevation > stops[0]) {
      high = last;
      while (high - low > 1) {
        var middle = (low + high) >> 1;
        if (stops[middle] <= elevation) low = middle;
        else high = middle;
      }
    }
    var t = high === low ? 0 : (elevation - stops[low]) / (stops[high] - stops[low]);
    var a = colors[4 * low + 3] + (colors[4 * high + 3] - colors[4 * low + 3]) * t;
    if (a <= 0) { data[o + 3] = 0; continue; }
    for (var channel = 0; channel < 3; channel++) {
      var premultiplied = colors[4 * low + channel] + (colors[4 * high + channel] - colors[4 * low + channel]) * t;
      data[o + channel] = clamp(premultiplied / a, 0, 255);
    }
    data[o + 3] = clamp(a * 255, 0, 255);
  }
  return data;
}

export { shadeDEM, reliefStops, reliefDEM };
