import { parseColor } from './expressions.mjs';
import { clamp, root, now } from './util.mjs';

// 3D buildings (fill-extrusion). The camera is orthographic -- rotation
// plus the same pitch foreshortening as the ground -- so a building is a
// prism: its footprint, walls swept up by the per-meter "up" offset from
// mapMetrics, and the roof. Prisms are drawn back to front, each with the
// walls that face the viewer before its roof, and shaded with MapLibre's
// default light (viewport anchor, position [1.15, 210, 30], intensity
// 0.5). A translucent layer is composed opaque offscreen first, as in
// MapLibre, so buildings never show through one another.
var LIGHT_X = 0.2875;
var LIGHT_Y = -0.498;
var LIGHT_Z = 0.996;
var shades = new Map();
var extrusionCanvas = null;

// Sutherland-Hodgman against one side of the tile square; side 0/1 clip
// x/y at 0, side 2/3 at the extent. Clipped points lie exactly on it.
function clipRing(ring, side, extent) {
  var axis = side & 1;
  var bound = side < 2 ? 0 : extent;
  var n = ring.length / 2;
  var out = [];
  for (var i = 0; i < n; i++) {
    var j = (i + n - 1) % n;
    var previous = ring[2 * j + axis];
    var current = ring[2 * i + axis];
    var inside = side < 2 ? current >= bound : current <= bound;
    if (inside !== (side < 2 ? previous >= bound : previous <= bound)) {
      var t = (bound - previous) / (current - previous);
      var other = ring[2 * j + 1 - axis] + (ring[2 * i + 1 - axis] - ring[2 * j + 1 - axis]) * t;
      out.push(axis ? other : bound, axis ? bound : other);
    }
    if (inside) out.push(ring[2 * i], ring[2 * i + 1]);
  }
  return out;
}

// Tile-unit prism of one polygon, cached on the feature. Rings are clipped
// to the tile square, so the copies in neighbouring tiles meet without a
// seam and edges on the square are no walls. A wall keeps its outward
// normal: the first ring winds like every exterior, holes the other way.
function extrusionPrism(feature) {
  if (feature._prism) return feature._prism;
  var layer = feature._layer;
  var extent = layer.extent;
  var coords = layer.coords;
  var rings = [];
  var walls = [];
  var sumX = 0;
  var sumY = 0;
  var count = 0;
  var exterior = 0;
  var box = [Infinity, Infinity, -Infinity, -Infinity];
  for (var p = feature._partStart; p < feature._partEnd; p++) {
    var ring = [];
    var i;
    for (i = layer.parts[p]; i < layer.parts[p + 1]; i++) ring.push(coords[2 * i], coords[2 * i + 1]);
    if (!exterior) {
      var area = 0;
      for (i = 0; i < ring.length; i += 2) area += ring[i] * ring[(i + 3) % ring.length] - ring[(i + 2) % ring.length] * ring[i + 1];
      exterior = area < 0 ? -1 : 1;
    }
    for (var side = 0; side < 4; side++) ring = clipRing(ring, side, extent);
    var n = ring.length / 2;
    if (n < 3) continue;
    rings.push(ring);
    for (i = 0; i < n; i++) {
      var j = (i + 1) % n;
      var x1 = ring[2 * i];
      var y1 = ring[2 * i + 1];
      var x2 = ring[2 * j];
      var y2 = ring[2 * j + 1];
      sumX += x1;
      sumY += y1;
      count++;
      box[0] = Math.min(box[0], x1);
      box[1] = Math.min(box[1], y1);
      box[2] = Math.max(box[2], x1);
      box[3] = Math.max(box[3], y1);
      if ((x1 === x2 && (x1 === 0 || x1 === extent)) || (y1 === y2 && (y1 === 0 || y1 === extent))) continue;
      var length = Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1));
      if (length) walls.push(x1, y1, x2, y2, (y2 - y1) * exterior / length, (x1 - x2) * exterior / length);
    }
  }
  return (feature._prism = { rings: rings, walls: walls, box: box, x: count ? sumX / count : 0, y: count ? sumY / count : 0 });
}

// Triangulates a polygon with holes (flat [x, y, …] rings, unclosed) by
// ear clipping after bridging each hole into the outer ring. Building
// footprints are small, so the simple quadratic method is fast enough.
// Returns flat triangle corner coordinates [x, y, x, y, x, y, …].
function signedRingArea(ring) {
  var area = 0;
  for (var i = 0, n = ring.length; i < n; i += 2) {
    var j = (i + 2) % n;
    area += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
  }
  return area / 2;
}

function reversedRing(ring) {
  var out = new Array(ring.length);
  for (var i = 0, n = ring.length / 2; i < n; i++) {
    out[2 * i] = ring[2 * (n - 1 - i)];
    out[2 * i + 1] = ring[2 * (n - 1 - i) + 1];
  }
  return out;
}

function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  var d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  var d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  var d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  var d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function bridgeHole(outer, hole) {
  // The hole's rightmost vertex joins the nearest outer vertex that it can
  // see without crossing an edge of either ring.
  var h = 0;
  for (var i = 2; i < hole.length; i += 2) if (hole[i] > hole[h]) h = i;
  var hx = hole[h];
  var hy = hole[h + 1];
  var order = [];
  for (i = 0; i < outer.length; i += 2) order.push(i);
  order.sort(function (a, b) {
    return (outer[a] - hx) * (outer[a] - hx) + (outer[a + 1] - hy) * (outer[a + 1] - hy) -
      (outer[b] - hx) * (outer[b] - hx) - (outer[b + 1] - hy) * (outer[b + 1] - hy);
  });
  var best = order[0];
  for (var o = 0; o < order.length && o < 64; o++) {
    var k = order[o];
    var ox = outer[k];
    var oy = outer[k + 1];
    var blocked = false;
    for (var r = 0; r < 2 && !blocked; r++) {
      var ring = r ? hole : outer;
      for (i = 0; i < ring.length && !blocked; i += 2) {
        var j = (i + 2) % ring.length;
        blocked = segmentsCross(hx, hy, ox, oy, ring[i], ring[i + 1], ring[j], ring[j + 1]);
      }
    }
    if (!blocked) { best = k; break; }
  }
  var merged = outer.slice(0, best + 2);
  for (i = 0; i <= hole.length; i += 2) {
    var index = (h + i) % hole.length;
    merged.push(hole[index], hole[index + 1]);
  }
  merged.push(outer[best], outer[best + 1]);
  return merged.concat(outer.slice(best + 2));
}

function triangulate(rings, out) {
  out = out || [];
  var polygons = [];
  var sign = 0;
  for (var r = 0; r < rings.length; r++) {
    var ring = rings[r];
    if (ring.length < 6) continue;
    var area = signedRingArea(ring);
    if (!area) continue;
    if (!sign) sign = area > 0 ? 1 : -1;
    if ((area > 0 ? 1 : -1) === sign || !polygons.length) polygons.push({ outer: area > 0 ? ring : reversedRing(ring), holes: [] });
    else polygons[polygons.length - 1].holes.push(area < 0 ? ring : reversedRing(ring));
  }
  for (var p = 0; p < polygons.length; p++) {
    var points = polygons[p].outer;
    var holes = polygons[p].holes.slice().sort(function (a, b) {
      var maxA = -Infinity;
      var maxB = -Infinity;
      for (var i = 0; i < a.length; i += 2) maxA = Math.max(maxA, a[i]);
      for (i = 0; i < b.length; i += 2) maxB = Math.max(maxB, b[i]);
      return maxB - maxA;
    });
    for (var h = 0; h < holes.length && points.length < 4096; h++) points = bridgeHole(points, holes[h]);
    clipEars(points, out);
  }
  return out;
}

function clipEars(points, out) {
  var n = points.length / 2;
  var next = new Int32Array(n);
  var prev = new Int32Array(n);
  for (var i = 0; i < n; i++) { next[i] = (i + 1) % n; prev[i] = (i + n - 1) % n; }
  var remaining = n;
  var current = 0;
  var stall = 0;
  while (remaining > 3 && stall < remaining) {
    var a = prev[current];
    var c = next[current];
    var ax = points[2 * a], ay = points[2 * a + 1];
    var bx = points[2 * current], by = points[2 * current + 1];
    var cx = points[2 * c], cy = points[2 * c + 1];
    var cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    var ear = cross > 0;
    if (ear) {
      for (var k = next[c]; k !== a; k = next[k]) {
        var px = points[2 * k], py = points[2 * k + 1];
        if ((px === ax && py === ay) || (px === bx && py === by) || (px === cx && py === cy)) continue;
        if ((bx - ax) * (py - ay) - (by - ay) * (px - ax) >= 0 && (cx - bx) * (py - by) - (cy - by) * (px - bx) >= 0 &&
          (ax - cx) * (py - cy) - (ay - cy) * (px - cx) >= 0) { ear = false; break; }
      }
    }
    if (ear) {
      out.push(ax, ay, bx, by, cx, cy);
      next[a] = c;
      prev[c] = a;
      remaining--;
      stall = 0;
      current = c;
    } else {
      current = next[current];
      stall++;
    }
  }
  // Leftovers of a degenerate ring: a fan keeps the roof closed.
  if (remaining >= 3) {
    var first = current;
    for (var v = next[first]; next[v] !== first; v = next[v]) {
      out.push(points[2 * first], points[2 * first + 1], points[2 * v], points[2 * v + 1], points[2 * next[v]], points[2 * next[v] + 1]);
    }
  }
  return out;
}

// WebGL program for buildings in the tilted view. Positions are tile units
// and meters; the matrix carries the tile and the perspective camera, and
// shading reproduces shadeOf() (MapLibre's default light).
var EXTRUSION_VERTEX = 'attribute vec3 a_pos;attribute vec2 a_normal;attribute vec4 a_color;attribute vec2 a_shade;' +
  'uniform mat4 u_matrix;uniform vec2 u_light;varying vec4 v_color;' +
  'void main(){gl_Position=u_matrix*vec4(a_pos,1.0);' +
  'float light=a_shade.y>0.5?' + LIGHT_Z + ':dot(a_normal,u_light);' +
  'float f=(0.5+(max(1.5-a_color.a,1.0)-0.5)*clamp(light,0.0,1.0))*a_shade.x;' +
  'v_color=vec4(min(a_color.rgb*f,vec3(1.0)),1.0);}';
var EXTRUSION_FRAGMENT = 'precision mediump float;varying vec4 v_color;void main(){gl_FragColor=v_color;}';

function extrusionProgram(gl) {
  function shader(type, sourceText) {
    var compiled = gl.createShader(type);
    gl.shaderSource(compiled, sourceText);
    gl.compileShader(compiled);
    return gl.getShaderParameter(compiled, gl.COMPILE_STATUS) ? compiled : null;
  }
  var vertex = shader(gl.VERTEX_SHADER, EXTRUSION_VERTEX);
  var fragment = shader(gl.FRAGMENT_SHADER, EXTRUSION_FRAGMENT);
  if (!vertex || !fragment) return null;
  var program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  return {
    program: program,
    pos: gl.getAttribLocation(program, 'a_pos'),
    normal: gl.getAttribLocation(program, 'a_normal'),
    color: gl.getAttribLocation(program, 'a_color'),
    shade: gl.getAttribLocation(program, 'a_shade'),
    matrix: gl.getUniformLocation(program, 'u_matrix'),
    light: gl.getUniformLocation(program, 'u_light')
  };
}

// Column-major matrix from (tile x, tile y, meters) to clip space for a
// tile whose top-left is (ox, oy) raw pixels from the map centre.
function extrusionMatrix(camera, ox, oy, scale, perMeter, out) {
  var d = camera.distance;
  var sinP = camera.sinPitch;
  var cosP = camera.cosPitch;
  var cosA = camera.cosBearing;
  var sinA = camera.sinBearing;
  var hw = camera.width / 2;
  var hh = camera.height / 2;
  var near = d * 0.02;
  var far = d * 12;
  var depthA = (far + near) / (far - near);
  var depthB = -2 * far * near / (far - near);
  // Rows of x_r, y_r and z in (tx, ty, meters, 1).
  var xr = [scale * cosA, -scale * sinA, 0, cosA * ox - sinA * oy];
  var yr = [scale * sinA, scale * cosA, 0, sinA * ox + cosA * oy];
  var zr = [0, 0, perMeter, 0];
  for (var c = 0; c < 4; c++) {
    var w = (c === 3 ? d : 0) - sinP * yr[c] - cosP * zr[c];
    out[c * 4] = d / hw * xr[c];
    out[c * 4 + 1] = -d / hh * (cosP * yr[c] - sinP * zr[c]);
    out[c * 4 + 2] = depthA * w + (c === 3 ? depthB : 0);
    out[c * 4 + 3] = w;
  }
  return out;
}

// MapLibre's directional wall light and vertical gradient, quantised to
// 64 steps. An instruction parses its colour once; repeated walls hit its
// shade table without parsing or building a global cache key.
function shadeOf(instruction, normalLight, gradient, roof) {
  var color = roof ? instruction.roofColor || instruction.color : instruction.color;
  var table = roof ? instruction._roofShades : instruction._shades;
  if (!table) {
    table = [];
    var rgb = parseColor(color) || [0, 0, 0, 1];
    table.rgb = rgb;
    table.value = (rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722) / 255;
    if (roof) instruction._roofShades = table;
    else instruction._shades = table;
  }
  var value = table.value;
  var index = Math.round((0.5 + (Math.max(1.5 - value, 1) - 0.5) * clamp(normalLight, 0, 1)) * gradient * 64);
  if (table[index]) return table[index];
  var factor = index / 64;
  var key = color + '|' + Math.round(factor * 255);
  var result = shades.get(key);
  if (!result) {
    if (shades.size > 2048) shades.clear();
    var rgb = table.rgb;
    result = 'rgba(' + Math.round(Math.min(255, rgb[0] * factor)) + ',' + Math.round(Math.min(255, rgb[1] * factor)) + ',' +
      Math.round(Math.min(255, rgb[2] * factor)) + ',' + rgb[3] + ')';
    shades.set(key, result);
  }
  return (table[index] = result);
}

// pieces: { prism, x, y, scale, instruction } in the raw (pre-camera)
// canvas space of the geometry pass. `cull` widens the culling box (for a
// cache with a margin); `opaque` draws at full opacity for the caller to
// compose.
// With `job`, drawing is resumable: the first call culls and sorts, and
// each call draws until job.deadline; it returns true when done.
function drawExtrusions(ctx, pieces, metrics, cull, opaque, job) {
  var upX = metrics.extrudeDxPerMeter;
  var upY = metrics.extrudeDyPerMeter;
  // Depth follows the ground plane's screen y coordinate.
  var viewX = metrics.sine;
  var viewY = metrics.cosine;
  // The light stays fixed on screen: rotate it back into map space. It is
  // negated because MapLibre lights walls by their inward normal.
  var lightX = -viewY * LIGHT_X - viewX * LIGHT_Y;
  var lightY = viewX * LIGHT_X - viewY * LIGHT_Y;
  var view = cull || metrics.view;
  var i;
  var kept = 0;
  for (i = job && job.prepared ? pieces.length : 0; i < pieces.length; i++) {
    var item = pieces[i];
    var box = item.prism.box;
    var rise = item.instruction.height;
    // Cull by the footprint box swept up to the roof.
    if (item.x + box[0] * item.scale + Math.min(0, upX * rise) > view.x1 || item.x + box[2] * item.scale + Math.max(0, upX * rise) < view.x0 ||
      item.y + box[1] * item.scale + Math.min(0, upY * rise) > view.y1 || item.y + box[3] * item.scale + Math.max(0, upY * rise) < view.y0) continue;
    // Screen-down is towards the viewer: nearer prisms sort last.
    item.depth = (item.x + item.prism.x * item.scale) * viewX + (item.y + item.prism.y * item.scale) * viewY;
    pieces[kept++] = item;
  }
  if (!job || !job.prepared) {
    pieces.length = kept;
    pieces.sort(function (a, b) { return a.depth - b.depth || a.instruction.base - b.instruction.base; });
    if (job) job.prepared = true;
  }
  if (!pieces.length) return true;
  var opacity = opaque ? 1 : pieces[0].instruction.opacity;
  var target = ctx;
  if (opacity < 1 && typeof ctx.getTransform === 'function' && ctx.canvas) {
    extrusionCanvas = extrusionCanvas || root.document.createElement('canvas');
    if (extrusionCanvas.width !== ctx.canvas.width || extrusionCanvas.height !== ctx.canvas.height) {
      extrusionCanvas.width = ctx.canvas.width;
      extrusionCanvas.height = ctx.canvas.height;
    }
    target = extrusionCanvas.getContext('2d');
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.clearRect(0, 0, extrusionCanvas.width, extrusionCanvas.height);
    target.setTransform(ctx.getTransform());
  }
  target.globalAlpha = target === ctx ? opacity : 1;
  var visible = [];
  function nearer(a, b) {
    return (walls[b] + walls[b + 2] - walls[a] - walls[a + 2]) * viewX +
      (walls[b + 1] + walls[b + 3] - walls[a + 1] - walls[a + 3]) * viewY;
  }
  var walls;
  for (i = job ? job.index : 0; i < pieces.length; i++) {
    if (job && i > job.index && (i & 15) === 0 && now() > job.deadline) {
      job.index = i;
      return false;
    }
    var piece = pieces[i];
    var instruction = piece.instruction;
    var prism = piece.prism;
    var scale = piece.scale;
    var height = instruction.height;
    var base = Math.min(height, instruction.base);
    var topX = piece.x + upX * height;
    var topY = piece.y + upY * height;
    var w;
    if (height > base && metrics.pitch) {
      var baseX = piece.x + upX * base;
      var baseY = piece.y + upY * base;
      walls = prism.walls;
      var gradient = instruction.verticalGradient === false ? 0 : Math.sqrt(height / 150);
      var bottom = gradient ? clamp(base * gradient, 0.84, 1) : 1;
      var top = gradient ? clamp((1 + base) * gradient, 0.84, 1) : 1;
      visible.length = 0;
      for (w = 0; w < walls.length; w += 6) {
        if (walls[w + 4] * viewX + walls[w + 5] * viewY > 0) visible.push(w);
      }
      if (visible.length === 2) {
        if (nearer(visible[0], visible[1]) > 0) {
          var first = visible[0]; visible[0] = visible[1]; visible[1] = first;
        }
      } else if (visible.length > 2) visible.sort(nearer);
      // Consecutive walls of one shade share a path and a fill. Each quad
      // keeps one winding, so overlapping walls stay filled.
      var run = null;
      for (var v = visible.length - 1; v >= 0; v--) {
        w = visible[v];
        var light = walls[w + 4] * lightX + walls[w + 5] * lightY;
        var x1 = walls[w] * scale;
        var y1 = walls[w + 1] * scale;
        var x2 = walls[w + 2] * scale;
        var y2 = walls[w + 3] * scale;
        var style = bottom === top ? shadeOf(instruction, light, bottom) : null;
        if (!style || style !== run) {
          if (run) target.fill();
          target.beginPath();
          if (style) target.fillStyle = style;
          else {
            var fill = target.createLinearGradient(baseX + x1, baseY + y1, topX + x1, topY + y1);
            fill.addColorStop(0, shadeOf(instruction, light, bottom));
            fill.addColorStop(1, shadeOf(instruction, light, top));
            target.fillStyle = fill;
          }
        }
        run = style;
        if ((x2 - x1) * upY - (y2 - y1) * upX < 0) {
          var swapX = x1; x1 = x2; x2 = swapX;
          var swapY = y1; y1 = y2; y2 = swapY;
        }
        target.moveTo(baseX + x1, baseY + y1);
        target.lineTo(baseX + x2, baseY + y2);
        target.lineTo(topX + x2, topY + y2);
        target.lineTo(topX + x1, topY + y1);
        target.closePath();
        if (!style) target.fill();
      }
      if (run) target.fill();
    }
    target.beginPath();
    for (var r = 0; r < prism.rings.length; r++) {
      var ring = prism.rings[r];
      target.moveTo(topX + ring[0] * scale, topY + ring[1] * scale);
      for (w = 2; w < ring.length; w += 2) target.lineTo(topX + ring[w] * scale, topY + ring[w + 1] * scale);
      target.closePath();
    }
    target.fillStyle = shadeOf(instruction, LIGHT_Z, 1, true);
    target.fill('nonzero');
  }
  if (target !== ctx) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = opacity;
    ctx.drawImage(extrusionCanvas, 0, 0);
    ctx.restore();
  }
  if (job) job.index = pieces.length;
  return true;
}

export { extrusionPrism, drawExtrusions, extrusionProgram, triangulate, LIGHT_X, LIGHT_Y, extrusionMatrix, shadeOf, LIGHT_Z };
