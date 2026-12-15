import { clamp } from './util.mjs';
import { numberOr, evaluate } from './style.mjs';

// MVT geometry is stored at tile extent precision, which is unnecessary
// when a tile is shown small on screen. Simplify only the draw copy: the
// decoded cache and rendered-feature queries retain the source geometry.
function pointSegmentDistanceSquared(x, y, x1, y1, x2, y2) {
  var dx = x2 - x1;
  var dy = y2 - y1;
  var length = dx * dx + dy * dy;
  if (!length) { dx = x - x1; dy = y - y1; return dx * dx + dy * dy; }
  var fraction = clamp(((x - x1) * dx + (y - y1) * dy) / length, 0, 1);
  dx = x - (x1 + dx * fraction);
  dy = y - (y1 + dy * fraction);
  return dx * dx + dy * dy;
}

// Shifts a polyline of flat [x, y, …] pixels by `offset` to the right of
// its direction, mitring the corners (limited like MapLibre's joins).
function offsetLine(points, offset) {
  var count = points.length / 2;
  var result = new Array(points.length);
  for (var i = 0; i < count; i++) {
    var px = i > 0 ? points[2 * i] - points[2 * i - 2] : 0;
    var py = i > 0 ? points[2 * i + 1] - points[2 * i - 1] : 0;
    var nx = i < count - 1 ? points[2 * i + 2] - points[2 * i] : 0;
    var ny = i < count - 1 ? points[2 * i + 3] - points[2 * i + 1] : 0;
    var pl = Math.sqrt(px * px + py * py) || 1;
    var nl = Math.sqrt(nx * nx + ny * ny) || 1;
    // Right-hand normals (screen y points down) of both segments.
    var ax = i > 0 ? -py / pl : -ny / nl;
    var ay = i > 0 ? px / pl : nx / nl;
    var bx = i < count - 1 ? -ny / nl : ax;
    var by = i < count - 1 ? nx / nl : ay;
    var mx = ax + bx;
    var my = ay + by;
    var ml = Math.sqrt(mx * mx + my * my);
    if (ml > 1e-6) { mx /= ml; my /= ml; } else { mx = ax; my = ay; }
    // The mitre reaches offset / cos(half angle), at most 4× the offset.
    var reach = offset / Math.max(0.25, mx * ax + my * ay);
    result[2 * i] = points[2 * i] + mx * reach;
    result[2 * i + 1] = points[2 * i + 1] + my * reach;
  }
  for (i = 0; i < points.length; i++) points[i] = result[i];
  return points;
}

var keepScratch = new Uint8Array(1024);
var stackScratch = new Int32Array(2048);

// Douglas-Peucker over one flat coordinate range. Returns a shared keep
// mask (valid until the next call) or null when a ring would collapse.
function simplifyMask(coords, start, end, tolerance, closed) {
  var count = end - start;
  if (keepScratch.length < count) keepScratch = new Uint8Array(count * 2);
  if (stackScratch.length < count * 2 + 4) stackScratch = new Int32Array(count * 4 + 8);
  var keep = keepScratch;
  var stack = stackScratch;
  keep.fill(0, 0, count);
  keep[0] = keep[count - 1] = 1;
  var kept = 2;
  var top = 0;
  var toleranceSquared = tolerance * tolerance;
  stack[top++] = 0;
  stack[top++] = count - 1;
  while (top) {
    var last = stack[--top];
    var first = stack[--top];
    var ax = coords[2 * (start + first)];
    var ay = coords[2 * (start + first) + 1];
    var bx = coords[2 * (start + last)];
    var by = coords[2 * (start + last) + 1];
    var best = toleranceSquared;
    var index = -1;
    for (var p = first + 1; p < last; p++) {
      var distance = pointSegmentDistanceSquared(coords[2 * (start + p)], coords[2 * (start + p) + 1], ax, ay, bx, by);
      if (distance > best) { best = distance; index = p; }
    }
    if (index >= 0) {
      keep[index] = 1;
      kept++;
      stack[top++] = first;
      stack[top++] = index;
      stack[top++] = index;
      stack[top++] = last;
    }
  }
  return closed && kept < 3 ? null : keep;
}

// Emits a feature's lines or rings into a Canvas context or a Path2D,
// mapping tile units through origin + coordinate * scale. A positive
// tolerance (tile units) simplifies the emitted copy.
function emitPath(sink, feature, originX, originY, scale, close, tolerance) {
  var layer = feature._layer;
  var coords = layer.coords;
  for (var p = feature._partStart; p < feature._partEnd; p++) {
    var start = layer.parts[p];
    var end = layer.parts[p + 1];
    var keep = tolerance > 0 && end - start > (close ? 3 : 2) ? simplifyMask(coords, start, end, tolerance, close) : null;
    var first = true;
    for (var i = start; i < end; i++) {
      if (keep && !keep[i - start]) continue;
      var x = originX + coords[2 * i] * scale;
      var y = originY + coords[2 * i + 1] * scale;
      if (first) sink.moveTo(x, y);
      else sink.lineTo(x, y);
      first = false;
    }
    if (close && !first) sink.closePath();
  }
}

function emitCircles(sink, feature, originX, originY, scale, radius) {
  var layer = feature._layer;
  for (var i = layer.parts[feature._partStart]; i < layer.parts[feature._partEnd]; i++) {
    var x = originX + layer.coords[2 * i] * scale;
    var y = originY + layer.coords[2 * i + 1] * scale;
    sink.moveTo(x + radius, y);
    sink.arc(x, y, radius, 0, Math.PI * 2);
  }
}

// Paints the current (or a cached) path. `unit` converts CSS pixels into
// the context's user space: 1 for screen coordinates, 1 / scale for a
// Path2D kept in tile units.
var NO_DASH = [];

function instructionPainted(instruction) {
  return !!instruction && (instruction.opacity > 0 || instruction.type === 'circle' && instruction.strokeColor &&
    instruction.strokeWidth > 0 && instruction.strokeOpacity > 0);
}

// Feature-dependent opacity/width may reveal pixels after data or state
// updates, even when evaluating the layer without a feature returns zero.
function layerMayPaintGround(layer, zoom) {
  function positive(name, fallback) {
    var node = layer.props[name];
    return !!(node && node.props.length) || numberOr(evaluate(layer, name, zoom, null), fallback) > 0;
  }
  return positive(layer.type + '-opacity', 1) || layer.type === 'circle' &&
    positive('circle-stroke-width', 0) && positive('circle-stroke-opacity', 1);
}

function paintInstruction(ctx, instruction, unit, path) {
  var type = instruction.type;
  ctx.globalAlpha = instruction.opacity == null ? 1 : instruction.opacity;
  if (type === 'line') {
    ctx.strokeStyle = instruction.color;
    ctx.lineWidth = instruction.width * unit;
    ctx.lineCap = instruction.lineCap;
    ctx.lineJoin = instruction.lineJoin;
    // Dash lengths are in line widths (MapLibre's line-dasharray).
    if (ctx.setLineDash) {
      var dash = instruction.dash;
      ctx.setLineDash(dash ? dash.map(function (part) { return part * instruction.width * unit; }) : NO_DASH);
    }
    if (path) ctx.stroke(path);
    else ctx.stroke();
    return;
  }
  ctx.fillStyle = instruction.color;
  if (path) ctx.fill(path, 'nonzero');
  else ctx.fill('nonzero');
  var outline = type === 'fill';
  var strokeColor = outline ? instruction.outlineColor : instruction.strokeColor;
  var strokeWidth = outline ? instruction.outlineWidth : instruction.strokeWidth;
  if (strokeColor && strokeWidth) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth * unit;
    if (!outline && instruction.strokeOpacity != null) ctx.globalAlpha = instruction.strokeOpacity;
    // Keep fill outlines independent from a preceding line's cap/join.
    if (outline) {
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
    }
    if (path) ctx.stroke(path);
    else ctx.stroke();
  }
}

function drawFeature(ctx, feature, instruction, originX, originY, scale, tolerance) {
  if (!instruction || !instruction.type) return;
  ctx.beginPath();
  if (instruction.type === 'circle') emitCircles(ctx, feature, originX, originY, scale, instruction.radius);
  else emitPath(ctx, feature, originX, originY, scale, instruction.type === 'fill', tolerance);
  paintInstruction(ctx, instruction, 1);
}

export { instructionPainted, pointSegmentDistanceSquared, emitCircles, emitPath, NO_DASH, simplifyMask, offsetLine, paintInstruction, drawFeature, layerMayPaintGround };
