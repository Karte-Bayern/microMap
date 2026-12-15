import { finite, root } from './util.mjs';

function firstPointAnchor(feature, originX, originY, scale) {
  if (feature._partEnd <= feature._partStart) return null;
  var layer = feature._layer;
  var i = layer.parts[feature._partStart];
  return { x: originX + layer.coords[2 * i] * scale, y: originY + layer.coords[2 * i + 1] * scale, angle: 0 };
}

function boundsAnchor(feature, originX, originY, scale) {
  var layer = feature._layer;
  var coords = layer.coords;
  var start = layer.parts[feature._partStart];
  var end = layer.parts[feature._partEnd];
  if (!(end > start)) return null;
  var minX = Infinity;
  var minY = Infinity;
  var maxX = -Infinity;
  var maxY = -Infinity;
  for (var i = start; i < end; i++) {
    minX = Math.min(minX, coords[2 * i]);
    minY = Math.min(minY, coords[2 * i + 1]);
    maxX = Math.max(maxX, coords[2 * i]);
    maxY = Math.max(maxY, coords[2 * i + 1]);
  }
  return { x: originX + (minX + maxX) / 2 * scale, y: originY + (minY + maxY) / 2 * scale, angle: 0 };
}

// Midpoint of the longest part. Lengths and angles are measured in tile
// units: a uniform scale changes neither the fraction nor the direction.
function lineAnchor(feature, originX, originY, scale) {
  var layer = feature._layer;
  var coords = layer.coords;
  var selected = -1;
  var selectedLength = 0;
  var p;
  var i;
  for (p = feature._partStart; p < feature._partEnd; p++) {
    var length = 0;
    for (i = layer.parts[p] + 1; i < layer.parts[p + 1]; i++) {
      length += Math.sqrt(Math.pow(coords[2 * i] - coords[2 * i - 2], 2) + Math.pow(coords[2 * i + 1] - coords[2 * i - 1], 2));
    }
    if (length > selectedLength) {
      selected = p;
      selectedLength = length;
    }
  }
  if (selected < 0) return boundsAnchor(feature, originX, originY, scale);
  var target = selectedLength / 2;
  var travelled = 0;
  for (i = layer.parts[selected] + 1; i < layer.parts[selected + 1]; i++) {
    var startX = coords[2 * i - 2];
    var startY = coords[2 * i - 1];
    var deltaX = coords[2 * i] - startX;
    var deltaY = coords[2 * i + 1] - startY;
    var segmentLength = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
    if (!segmentLength) continue;
    if (travelled + segmentLength >= target) {
      var fraction = (target - travelled) / segmentLength;
      var angle = Math.atan2(deltaY, deltaX);
      if (angle > Math.PI / 2 || angle <= -Math.PI / 2) angle += Math.PI;
      return {
        x: originX + (startX + deltaX * fraction) * scale,
        y: originY + (startY + deltaY * fraction) * scale,
        angle: angle,
        length: selectedLength
      };
    }
    travelled += segmentLength;
  }
  return boundsAnchor(feature, originX, originY, scale);
}

function linePartsOf(feature, target) {
  var layer = feature._layer;
  for (var p = feature._partStart; p < feature._partEnd; p++) {
    var start = layer.parts[p];
    var end = layer.parts[p + 1];
    if (end - start < 2) continue;
    target.push(Array.prototype.slice.call(layer.coords, 2 * start, 2 * end));
  }
}

// MapLibre's mergeLines: OSM ways are split at every junction, so join
// same-text parts whose ends meet before placing labels along them.
function mergeLines(parts) {
  if (parts.length < 2 || parts.length > 256) return parts;
  var pending = parts.slice();
  var result = [];
  while (pending.length) {
    var line = pending.pop();
    for (var joined = true; joined;) {
      joined = false;
      for (var i = pending.length - 1; i >= 0; i--) {
        var other = pending[i];
        if (line[line.length - 2] === other[0] && line[line.length - 1] === other[1]) line = line.concat(other.slice(2));
        else if (other[other.length - 2] === line[0] && other[other.length - 1] === line[1]) line = other.concat(line.slice(2));
        else continue;
        pending.splice(i, 1);
        joined = true;
      }
    }
    result.push(line);
  }
  return result;
}

// Anchors along a flat [x, y, ...] line: its middle, or one per
// `spacing` tile units on long lines (symbol-spacing). Each anchor
// reports the line length it may use, for the text-fits-the-line test.
function lineAnchors(line, spacing) {
  var total = 0;
  var i;
  for (i = 2; i < line.length; i += 2) total += Math.sqrt(Math.pow(line[i] - line[i - 2], 2) + Math.pow(line[i + 1] - line[i - 1], 2));
  if (!total) return [];
  var count = spacing > 0 ? Math.max(1, Math.min(32, Math.floor(total / spacing))) : 1;
  var share = total / count;
  var anchors = [];
  var target = share / 2;
  var travelled = 0;
  for (i = 2; i < line.length && anchors.length < count; i += 2) {
    var dx = line[i] - line[i - 2];
    var dy = line[i + 1] - line[i - 1];
    var length = Math.sqrt(dx * dx + dy * dy);
    while (length && travelled + length >= target && anchors.length < count) {
      var fraction = (target - travelled) / length;
      var angle = Math.atan2(dy, dx);
      if (angle > Math.PI / 2 || angle <= -Math.PI / 2) angle += Math.PI;
      anchors.push({ x: line[i - 2] + dx * fraction, y: line[i - 1] + dy * fraction, angle: angle, length: share, along: target, line: line });
      target += share;
    }
    travelled += length;
  }
  return anchors;
}

function symbolAnchor(feature, instruction, originX, originY, scale) {
  if (instruction.placement === 'line' && feature.type === 2) return lineAnchor(feature, originX, originY, scale);
  if (feature.type === 1) return firstPointAnchor(feature, originX, originY, scale);
  return boundsAnchor(feature, originX, originY, scale);
}

// A bounded candidate list keeps a hostile or overly detailed source from
// turning the label pass into unbounded layout work. Callers cull
// off-screen candidates first, so the cap only applies to useful ones.
var MAX_LABELS = 2000;

function pushLabel(labels, style, candidate, x, y, origin, layer) {
  var icon = style.icon ? candidate.icon : '';
  if (labels.length >= MAX_LABELS || (!candidate.text && !icon)) return;
  labels.push({
    text: candidate.text,
    icon: icon,
    ax: x,
    ay: y,
    style: style,
    x: x + style.offsetX,
    y: y + style.offsetY,
    angle: candidate.angle,
    priority: style.priority,
    sortKey: finite(candidate.sortKey, 0),
    order: labels.length,
    candidate: candidate,
    origin: origin,
    layer: layer
  });
}

function collectSymbol(labels, feature, instruction, origin, scale) {
  if (labels.length >= MAX_LABELS) return;
  var anchor = symbolAnchor(feature, instruction, origin[0], origin[1], scale);
  if (!anchor) return;
  anchor.feature = feature;
  anchor.text = instruction.text;
  pushLabel(labels, instruction, anchor, anchor.x, anchor.y, origin);
}

// ctx.measureText forces the browser to shape/lay out the string, one of
// the pricier Canvas 2D calls. Text is measured once at a 100px reference
// size and scaled, so zoom-interpolated text sizes do not re-measure every
// frame. Shared across map instances and reset past a few thousand
// entries so an unbounded session cannot leak memory.
var textMetricsCache = new Map();

function measuredText(ctx, text, font) {
  var key = font + '\u0000' + text;
  var cached = textMetricsCache.get(key);
  if (cached) return cached;
  ctx.font = font;
  var measured = ctx.measureText ? ctx.measureText(text) : { width: text.length * 55 };
  var result = {
    width: finite(measured.width, text.length * 55),
    ascent: finite(measured.actualBoundingBoxAscent, 80),
    descent: finite(measured.actualBoundingBoxDescent, 20)
  };
  if (textMetricsCache.size >= 4000) textMetricsCache.clear();
  textMetricsCache.set(key, result);
  return result;
}

// Greedy word wrap for point labels (MapLibre's text-max-width, in ems),
// measured in reference units. Line labels always stay on one line.
function labelLayout(ctx, label) {
  var style = label.style;
  var wrap = style.maxWidth > 0 && style.placement !== 'line' ? style.maxWidth / style.size * 100 : 0;
  var key = style.measureFont + '|' + wrap;
  var candidate = label.candidate;
  if (candidate.layout && candidate.layout.key === key) return candidate.layout;
  var words = wrap ? label.text.split(' ') : null;
  var lines = [label.text];
  if (words && words.length > 1 && measuredText(ctx, label.text, style.measureFont).width > wrap) {
    lines = [];
    var current = '';
    for (var i = 0; i < words.length; i++) {
      var next = current ? current + ' ' + words[i] : words[i];
      if (current && measuredText(ctx, next, style.measureFont).width > wrap) {
        lines.push(current);
        current = words[i];
      } else current = next;
    }
    lines.push(current);
  }
  var width = 0;
  var metrics = measuredText(ctx, label.text, style.measureFont);
  for (var l = 0; l < lines.length; l++) width = Math.max(width, lines.length > 1 ? measuredText(ctx, lines[l], style.measureFont).width : metrics.width);
  var layout = { key: key, lines: lines, width: width, height: metrics.ascent + metrics.descent };
  candidate.layout = layout;
  return layout;
}

// Scripts whose letters change shape with their neighbours (Arabic,
// Hebrew, Indic, Thai, …) cannot be drawn one glyph at a time; their line
// labels stay straight.
var SHAPED_SCRIPT = /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0eff\u0f00-\u0fff\u1000-\u109f\u1780-\u18af\ufb1d-\ufdff\ufe70-\ufeff]/;

// Glyphs of a line label along its screen path (MapLibre's curved line
// labels): each character is centred on the line at its own tangent; the
// text reads left to right, and sharp bends (text-max-angle) or a line
// too short for the text leave the label out. Returns its collision box
// chain, or null.
function curvedBox(ctx, label, padding) {
  var style = label.style;
  var text = label.layout.lines[0];
  var path = label.path;
  var n = path.length / 2;
  var cumulative = [0];
  for (var i = 1; i < n; i++) {
    var dx = path[2 * i] - path[2 * i - 2];
    var dy = path[2 * i + 1] - path[2 * i - 1];
    cumulative.push(cumulative[i - 1] + Math.sqrt(dx * dx + dy * dy));
  }
  var total = cumulative[n - 1];
  var scale = label.scale || 1;
  var unit = style.size / 100 * scale;
  var chars = Array.from(text);
  var advances = [];
  var width = 0;
  for (i = 0; i < chars.length; i++) {
    advances.push(measuredText(ctx, chars[i], style.measureFont).width * unit + (i < chars.length - 1 ? style.letterSpacing * scale : 0));
    width += advances[i];
  }
  var at = label.pathAt;
  var start = at - width / 2;
  if (start < 0 || start + width > total) return null;
  function pointAt(distance, reverse) {
    if (reverse) distance = total - distance;
    var low = 0;
    var high = n - 1;
    while (high - low > 1) {
      var middle = (low + high) >> 1;
      if (cumulative[middle] <= distance) low = middle; else high = middle;
    }
    var length = cumulative[high] - cumulative[low] || 1;
    var t = (distance - cumulative[low]) / length;
    var ax = path[2 * low];
    var ay = path[2 * low + 1];
    var bx = path[2 * high];
    var by = path[2 * high + 1];
    var angle = reverse ? Math.atan2(ay - by, ax - bx) : Math.atan2(by - ay, bx - ax);
    return [ax + (bx - ax) * t, ay + (by - ay) * t, angle];
  }
  // Read left to right: walk the path backwards when it points left.
  var first = pointAt(start, false);
  var last = pointAt(start + width, false);
  var reverse = last[0] < first[0];
  if (reverse) start = total - at - width / 2;
  var glyphs = [];
  var chain = [];
  var bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, chain: chain };
  var offset = 0;
  var previous = null;
  var size = (style.size + 2 * padding) * scale;
  for (i = 0; i < chars.length; i++) {
    var point = pointAt(start + offset + advances[i] / 2, reverse);
    offset += advances[i];
    if (previous !== null) {
      var turn = point[2] - previous;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (Math.abs(turn) > style.maxAngle) return null;
    }
    previous = point[2];
    glyphs.push({ text: chars[i], x: point[0], y: point[1], angle: point[2] + style.rotate });
    if (chars[i] === ' ') continue;
    var box = { minX: point[0] - size / 2, minY: point[1] - size / 2, maxX: point[0] + size / 2, maxY: point[1] + size / 2 };
    chain.push(box);
    bounds.minX = Math.min(bounds.minX, box.minX);
    bounds.minY = Math.min(bounds.minY, box.minY);
    bounds.maxX = Math.max(bounds.maxX, box.maxX);
    bounds.maxY = Math.max(bounds.maxY, box.maxY);
  }
  if (!chain.length) return null;
  label.glyphs = glyphs;
  return bounds;
}

function labelBox(ctx, label) {
  var style = label.style;
  var layout = label.layout = labelLayout(ctx, label);
  label.glyphs = null;
  label.curvable = !!(label.path && style.placement === 'line' && layout.lines.length === 1 && !SHAPED_SCRIPT.test(label.text));
  var unit = style.size / 100;
  // A tilted view scales labels with distance (label.scale); label.top
  // stays in unscaled text units for drawing in a scaled context.
  var scale = label.scale || 1;
  var width = Math.max(1, layout.width * unit);
  var height = layout.lines.length > 1 ? layout.lines.length * style.lineHeight : Math.max(style.size, layout.height * unit);
  var padding = style.padding == null ? style.haloWidth + 2 : style.padding;
  if (style.placement === 'line' && (label.angle || label.curvable)) {
    // Rotated line labels are centered on their anchor. Like MapLibre's
    // collision circles, a chain of small boxes follows the text, so a
    // diagonal label does not block its whole axis-aligned bounding box.
    label.top = -height / 2;
    width *= scale;
    height *= scale;
    padding *= scale;
    var size = height + 2 * padding;
    var count = Math.max(1, Math.ceil((width + 2 * padding) / size));
    var step = (width + 2 * padding - size) / Math.max(1, count - 1);
    var angle = label.angle - (label.curvable ? style.rotate : 0);
    var dx = Math.cos(angle);
    var dy = Math.sin(angle);
    var chain = [];
    var bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, chain: chain };
    for (var i = 0; i < count; i++) {
      var along = count > 1 ? -(width + 2 * padding - size) / 2 + i * step : 0;
      var cx = label.x + dx * along;
      var cy = label.y + dy * along;
      var box = { minX: cx - size / 2, minY: cy - size / 2, maxX: cx + size / 2, maxY: cy + size / 2 };
      chain.push(box);
      bounds.minX = Math.min(bounds.minX, box.minX);
      bounds.minY = Math.min(bounds.minY, box.minY);
      bounds.maxX = Math.max(bounds.maxX, box.maxX);
      bounds.maxY = Math.max(bounds.maxY, box.maxY);
    }
    return bounds;
  }
  var left = style.textAlign === 'left' ? 0 : style.textAlign === 'right' ? -width : -width / 2;
  var top = style.textBaseline === 'top' ? 0 : style.textBaseline === 'bottom' ? -height : -height / 2;
  label.top = top;
  return symbolBox(label.x, label.y, left * scale, top * scale, width * scale, height * scale, label.angle, padding * scale);
}

// Canvas rotates the offset and anchor around the origin of the symbol.
function symbolBox(x, y, left, top, width, height, angle, padding) {
  if (angle) {
    var cos = Math.cos(angle), sin = Math.sin(angle);
    var cx = left + width / 2, cy = top + height / 2;
    var rx = Math.abs(cos) * width / 2 + Math.abs(sin) * height / 2;
    var ry = Math.abs(sin) * width / 2 + Math.abs(cos) * height / 2;
    left = cx * cos - cy * sin - rx;
    top = cx * sin + cy * cos - ry;
    width = 2 * rx;
    height = 2 * ry;
  }
  return { minX: x + left - padding, minY: y + top - padding, maxX: x + left + width + padding, maxY: y + top + height + padding };
}

// A 64px grid of placed label boxes. Boxes are culled to the viewport
// first, so numeric cell keys stay small and unique.
function collides(cells, box, insert) {
  var minX = Math.floor(box.minX / 64);
  var maxX = Math.floor(box.maxX / 64);
  var maxY = Math.floor(box.maxY / 64);
  for (var y = Math.floor(box.minY / 64); y <= maxY; y++) {
    for (var x = minX; x <= maxX; x++) {
      var key = x * 4096 + y;
      var list = cells.get(key);
      if (insert) {
        if (list) list.push(box);
        else cells.set(key, [box]);
      } else if (list) {
        for (var i = 0; i < list.length; i++) {
          var other = list[i];
          if (box.minX < other.maxX && box.maxX > other.minX && box.minY < other.maxY && box.maxY > other.minY) return true;
        }
      }
    }
  }
  return false;
}

// Rotated text is rasterised again at every new angle, which made each
// frame of a rotation slow. Like MapLibre's glyph atlas, a rotated label
// is drawn once, upright, into a small sprite and then only transformed.
var labelSprites = new Map();

function labelSprite(ctx, text, style, scale) {
  var key = style.font + '|' + style.color + '|' + style.haloColor + '|' + style.haloWidth + '|' + scale + '|' + text;
  var sprite = labelSprites.get(key);
  if (sprite) return sprite;
  var halo = style.haloColor && style.haloWidth ? style.haloWidth : 0;
  var metrics = measuredText(ctx, text, style.measureFont);
  var spriteWidth = Math.ceil(metrics.width * style.size / 100 + 2 * halo + 4);
  var spriteHeight = Math.ceil(style.size * 1.5 + 2 * halo + 4);
  var canvas = root.document.createElement('canvas');
  canvas.width = Math.ceil(spriteWidth * scale);
  canvas.height = Math.ceil(spriteHeight * scale);
  var sprite2d = canvas.getContext('2d');
  if (!sprite2d) return null;
  sprite2d.scale(scale, scale);
  sprite2d.font = style.font;
  sprite2d.textAlign = 'center';
  sprite2d.textBaseline = 'middle';
  if (halo && sprite2d.strokeText) {
    sprite2d.strokeStyle = style.haloColor;
    sprite2d.lineWidth = halo * 2;
    sprite2d.lineJoin = 'round';
    sprite2d.strokeText(text, spriteWidth / 2, spriteHeight / 2);
  }
  sprite2d.fillStyle = style.color;
  sprite2d.fillText(text, spriteWidth / 2, spriteHeight / 2);
  if (labelSprites.size >= 1500) labelSprites.clear();
  labelSprites.set(key, sprite = { canvas: canvas, width: spriteWidth, height: spriteHeight });
  return sprite;
}

// Screen box of a symbol's icon around its anchor; MapLibre's icon-anchor
// names the side of the image at the anchor, icon-offset is in image
// pixels times icon-size.
function iconBoxOf(label, icon, image) {
  var scale = label.scale || 1;
  var iconWidth = image.width * icon.size * scale;
  var iconHeight = image.height * icon.size * scale;
  if (icon.fit !== 'none' && label.text && label.layout) {
    var padding = Array.isArray(icon.fitPadding) ? icon.fitPadding : [0, 0, 0, 0];
    var textWidth = label.layout.width * label.style.size / 100;
    var textHeight = label.layout.lines.length > 1 ? label.layout.lines.length * label.style.lineHeight : Math.max(label.style.size, label.layout.height * label.style.size / 100);
    var fitWidth = textWidth + finite(padding[1], 0) + finite(padding[3], 0);
    var fitHeight = textHeight + finite(padding[0], 0) + finite(padding[2], 0);
    if (icon.fit === 'width' || icon.fit === 'both') iconWidth = Math.max(1, fitWidth);
    if (icon.fit === 'height' || icon.fit === 'both') iconHeight = Math.max(1, fitHeight);
  }
  var anchor = icon.anchor;
  var left = (anchor[2] === 1 ? 0 : anchor[2] === -1 ? -iconWidth : -iconWidth / 2) + finite(icon.offset[0], 0) * icon.size * scale;
  var top = (anchor[3] === 1 ? 0 : anchor[3] === -1 ? -iconHeight : -iconHeight / 2) + finite(icon.offset[1], 0) * icon.size * scale;
  var rotation = icon.rotate * Math.PI / 180 + (label.style.placement === 'line' ? (label.angle || 0) - label.style.rotate : 0);
  var box = symbolBox(label.ix, label.iy, left, top, iconWidth, iconHeight, rotation, icon.padding);
  box.left = left;
  box.top = top;
  box.width = iconWidth;
  box.height = iconHeight;
  box.rotation = rotation;
  return box;
}

// SDF icons are single-colour masks tinted with icon-color.
function iconSource(image, color) {
  if (!image.sdf) return image.source;
  var tinted = image.tinted || (image.tinted = new Map());
  var canvas = tinted.get(color);
  if (canvas) return canvas;
  canvas = root.document.createElement('canvas');
  canvas.width = image.sw;
  canvas.height = image.sh;
  var tint = canvas.getContext('2d');
  tint.drawImage(image.source, image.sx, image.sy, image.sw, image.sh, 0, 0, image.sw, image.sh);
  tint.globalCompositeOperation = 'source-in';
  tint.fillStyle = color;
  tint.fillRect(0, 0, image.sw, image.sh);
  if (tinted.size > 16) tinted.clear();
  tinted.set(color, canvas);
  return canvas;
}

function drawIcon(ctx, label, icon, image, box) {
  var source = iconSource(image, icon.color);
  var tintedWhole = source !== image.source;
  ctx.save();
  ctx.globalAlpha = icon.opacity;
  if (icon.haloWidth > 0 && icon.haloColor && icon.haloColor !== 'rgba(0,0,0,0)') {
    ctx.shadowColor = icon.haloColor;
    ctx.shadowBlur = icon.haloWidth + icon.haloBlur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }
  ctx.translate(label.ix, label.iy);
  if (box.rotation) ctx.rotate(box.rotation);
  ctx.drawImage(source, tintedWhole ? 0 : image.sx, tintedWhole ? 0 : image.sy, image.sw, image.sh, box.left, box.top, box.width, box.height);
  ctx.restore();
}

function onScreen(box, viewportWidth, viewportHeight) {
  return !(box.maxX < 0 || box.minX > viewportWidth || box.maxY < 0 || box.minY > viewportHeight);
}

// MapLibre places symbols from the top style layer down and, within a
// layer, by ascending symbol-sort-key; compact styles use `priority`.
// Icon and text of one symbol follow MapLibre's rules: both or neither,
// unless text-optional or icon-optional lets one go alone.
function drawLabels(ctx, labels, viewportWidth, viewportHeight, resolveImage) {
  var placed = new Map();
  var sprites = typeof ctx.getTransform === 'function' && root.document && typeof root.document.createElement === 'function';
  var pixelScale = 1;
  var current = sprites ? ctx.getTransform() : null;
  if (!current || !isFinite(current.a)) sprites = false;
  else pixelScale = Math.round(Math.sqrt(current.a * current.a + current.b * current.b) * 100) / 100 || 1;
  labels.sort(function (left, right) {
    return right.priority - left.priority || left.sortKey - right.sortKey || left.order - right.order;
  });
  var cells = new Map();
  for (var i = 0; i < labels.length; i++) {
    var label = labels[i];
    var style = label.style;
    var box = label.text && style.opacity > 0 ? labelBox(ctx, label) : null;
    // A curved line label is laid out only if its straight box (a close
    // approximation) is free: most candidates collide and need no layout.
    if (box && label.curvable) {
      var blocked = false;
      var straight = box.chain || [box];
      if (!style.allowOverlap) for (var c = 0; c < straight.length && !blocked; c++) blocked = collides(cells, straight[c], false);
      box = blocked ? null : curvedBox(ctx, label, style.padding == null ? style.haloWidth + 2 : style.padding);
    }
    var icon = style.icon;
    var image = label.icon && icon && icon.opacity > 0 && resolveImage ? resolveImage(label.icon) : null;
    if (image && icon.fit !== 'none' && label.text && !label.layout) labelLayout(ctx, label);
    var iconBox = image ? iconBoxOf(label, icon, image) : null;
    if (box && !onScreen(box, viewportWidth, viewportHeight)) box = null;
    if (iconBox && !onScreen(iconBox, viewportWidth, viewportHeight)) iconBox = null;
    if (!box && !iconBox) continue;
    var parts = box ? box.chain || [box] : [];
    var placeText = !!box;
    var placeIcon = !!iconBox;
    for (var b = 0; b < parts.length && !style.allowOverlap && placeText; b++) placeText = !collides(cells, parts[b], false);
    if (placeIcon && !icon.allowOverlap) placeIcon = !collides(cells, iconBox, false);
    if (box && iconBox) {
      if (style.textOptional && !icon.optional) placeText = placeText && placeIcon;
      else if (icon.optional && !style.textOptional) placeIcon = placeIcon && placeText;
      else if (!style.textOptional) placeText = placeIcon = placeText && placeIcon;
    }
    if (!placeText && !placeIcon) continue;
    for (b = 0; b < parts.length && placeText && !style.ignorePlacement; b++) collides(cells, parts[b], true);
    if (placeIcon && !icon.ignorePlacement) collides(cells, iconBox, true);
    // Pick only the parts that survived placement, including symbols
    // that ignore collisions. Callback styles have no layer descriptor.
    var feature = label.candidate.feature;
    var key = label.layer || feature;
    if (!placed.has(key)) placed.set(key, []);
    if (!placeText) parts = [];
    if (placeIcon) parts.push(iconBox);
    placed.get(key).push({ feature: feature, origin: label.origin, parts: parts });
    if (placeIcon) drawIcon(ctx, label, icon, image, iconBox);
    if (!placeText) continue;
    var lines = label.layout.lines;
    var multi = lines.length > 1;
    ctx.save();
    ctx.globalAlpha = style.opacity;
    ctx.font = style.font;
    ctx.textAlign = style.textAlign;
    ctx.textBaseline = multi ? 'middle' : style.textBaseline;
    if (label.glyphs) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (var g = 0; g < label.glyphs.length; g++) {
        var glyph = label.glyphs[g];
        if (glyph.text === ' ') continue;
        var glyphSprite = sprites ? labelSprite(ctx, glyph.text, style, pixelScale) : null;
        ctx.save();
        ctx.translate(glyph.x, glyph.y);
        ctx.rotate(glyph.angle);
        if (label.scale && label.scale !== 1) ctx.scale(label.scale, label.scale);
        if (glyphSprite) ctx.drawImage(glyphSprite.canvas, -glyphSprite.width / 2, -glyphSprite.height / 2, glyphSprite.width, glyphSprite.height);
        else {
          if (style.haloColor && style.haloWidth && ctx.strokeText) {
            ctx.strokeStyle = style.haloColor;
            ctx.lineWidth = style.haloWidth * 2;
            ctx.lineJoin = 'round';
            ctx.strokeText(glyph.text, 0, 0);
          }
          ctx.fillStyle = style.color;
          if (ctx.fillText) ctx.fillText(glyph.text, 0, 0);
        }
        ctx.restore();
      }
      ctx.restore();
      continue;
    }
    ctx.translate(label.x, label.y);
    if (label.angle) ctx.rotate(label.angle);
    if (label.scale && label.scale !== 1) ctx.scale(label.scale, label.scale);
    var sprite = sprites && label.angle && style.placement === 'line' && !multi ? labelSprite(ctx, lines[0], style, pixelScale) : null;
    if (sprite) {
      ctx.drawImage(sprite.canvas, -sprite.width / 2, -sprite.height / 2, sprite.width, sprite.height);
      ctx.restore();
      continue;
    }
    for (var l = 0; l < lines.length; l++) {
      var y = multi ? label.top + (l + 0.5) * style.lineHeight : 0;
      if (style.haloColor && style.haloWidth && ctx.strokeText) {
        ctx.strokeStyle = style.haloColor;
        ctx.lineWidth = style.haloWidth * 2;
        ctx.lineJoin = 'round';
        ctx.strokeText(lines[l], 0, y);
      }
      ctx.fillStyle = style.color;
      if (ctx.fillText) ctx.fillText(lines[l], 0, y);
    }
    ctx.restore();
  }
  return placed;
}

export { measuredText, linePartsOf, symbolAnchor, mergeLines, lineAnchors, collectSymbol, MAX_LABELS, pushLabel, drawLabels };
