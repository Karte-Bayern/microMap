import { compileCondition, GEOMETRY_TYPES } from './expressions.mjs';
import { clamp, finite, own } from './util.mjs';
import { instructionPainted, pointSegmentDistanceSquared } from './geometry.mjs';
import { cloneStyleValue, passesFilter, callbackInstructions, rasterLayer } from './style.mjs';
import { clusterFeature, lonLatOfWorld } from './clustering.mjs';

function createQueries({ map, screenPoint, mapMetrics, stateKey, featureStates, geojsonClusterZoom, sourceKey, tileOrigin, layerVisible, zoomOf, bucketFor, groupInstruction }, current) {
  function queryPoint(value) {
    if (Array.isArray(value)) value = { x: value[0], y: value[1] };
    if (!value || !isFinite(+value.x) || !isFinite(+value.y)) return null;
    return [+value.x, +value.y];
  }

  function queryOptions(value) {
    value = value || {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('microMap.vector: query options must be an object');
    }
    var layers = null;
    if (value.layers != null) {
      if (!Array.isArray(value.layers) || !value.layers.every(function (id) { return typeof id === 'string'; })) {
        throw new Error('microMap.vector: query layers must be an array of style-layer ids');
      }
      layers = Object.create(null);
      for (var i = 0; i < value.layers.length; i++) layers[value.layers[i]] = true;
    }
    var filter = null;
    if (value.filter != null) {
      try {
        filter = { filter: compileCondition(value.filter, 0, Object.create(null)) };
      } catch (error) {
        throw new Error('microMap.vector: query filter: ' + error.message.replace('microMap.vector: ', ''));
      }
    }
    return { layers: layers, radius: clamp(finite(value.radius, 3), 0, 32), filter: filter };
  }

  // The Canvas geometry pass applies rotation and pitch as one affine
  // transform. Invert it once for fill containment; for distance tests,
  // the screen vertical coordinate is unsquished before undoing rotation.
  function rawQueryPoint(point, metrics) {
    if (metrics.camera) {
      var ground = metrics.camera.unproject(point[0], point[1]);
      return [metrics.width / 2 + ground[0], metrics.height / 2 + ground[1]];
    }
    var cosine = metrics.cosine;
    var sine = metrics.sine;
    var dx = point[0] - metrics.width / 2;
    var dy = (point[1] - metrics.height / 2) / Math.max(0.05, metrics.pitchScale);
    return [metrics.width / 2 + dx * cosine + dy * sine,
      metrics.height / 2 - dx * sine + dy * cosine];
  }

  function onSegment(x, y, x1, y1, x2, y2) {
    return Math.abs((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1)) < 1e-7 &&
      x >= Math.min(x1, x2) - 1e-7 && x <= Math.max(x1, x2) + 1e-7 &&
      y >= Math.min(y1, y2) - 1e-7 && y <= Math.max(y1, y2) + 1e-7;
  }

  // Canvas fills use the non-zero winding rule. Keep picking in exactly the
  // same coordinate space and rule, including holes and nested rings.
  function containsPolygon(feature, x, y, origin, scale) {
    var layer = feature._layer;
    var coords = layer.coords;
    var winding = 0;
    for (var p = feature._partStart; p < feature._partEnd; p++) {
      var start = layer.parts[p];
      var length = layer.parts[p + 1] - start;
      for (var i = 0; i < length; i++) {
        var a = start + i;
        var b = start + (i + 1) % length;
        var x1 = origin[0] + coords[2 * a] * scale;
        var y1 = origin[1] + coords[2 * a + 1] * scale;
        var x2 = origin[0] + coords[2 * b] * scale;
        var y2 = origin[1] + coords[2 * b + 1] * scale;
        if (onSegment(x, y, x1, y1, x2, y2)) return true;
        if (y1 <= y) {
          if (y2 > y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) > 0) winding++;
        } else if (y2 <= y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) < 0) winding--;
      }
    }
    return winding !== 0;
  }

  function featureHit(feature, instruction, raw, radius, origin, scale, metrics) {
    if (!instructionPainted(instruction)) return false;
    var type = instruction.type;
    if (type === 'fill') return containsPolygon(feature, raw[0], raw[1], origin, scale);
    if (type === 'fill-extrusion') {
      if (metrics.camera) {
        // Walk the view ray from the roof down to the base.
        var screen = screenPoint(raw[0], raw[1], metrics);
        var perMeter = 1 / Math.max(1e-9, metrics.metersPerPixel);
        for (var step = 0; step <= 8; step++) {
          var lift = (instruction.base + (instruction.height - instruction.base) * (1 - step / 8)) * perMeter;
          var ground = metrics.camera.unprojectAt(screen[0], screen[1], lift);
          if (ground && containsPolygon(feature, metrics.width / 2 + ground[0], metrics.height / 2 + ground[1], origin, scale)) return true;
        }
        return false;
      }
      // A pitched building covers its footprint swept up to the roof.
      var steps = metrics.pitch && instruction.height > 0 ? 8 : 0;
      for (var k = 0; k <= steps; k++) {
        var rise = instruction.base + (instruction.height - instruction.base) * (steps ? 1 - k / steps : 0);
        if (containsPolygon(feature, raw[0] - metrics.extrudeDxPerMeter * rise, raw[1] - metrics.extrudeDyPerMeter * rise, origin, scale)) return true;
      }
      return false;
    }
    var limit = type === 'line' ? instruction.width / 2 + radius : instruction.radius + instruction.strokeWidth / 2 + radius;
    if ((type !== 'line' && type !== 'circle') || !(limit > 0)) return false;
    var layer = feature._layer;
    var coords = layer.coords;
    var screen = screenPoint(raw[0], raw[1], metrics);
    for (var p = feature._partStart; p < feature._partEnd; p++) {
      for (var i = layer.parts[p]; i < layer.parts[p + 1]; i++) {
        var point = screenPoint(origin[0] + coords[2 * i] * scale, origin[1] + coords[2 * i + 1] * scale, metrics);
        if (type === 'circle') {
          if ((screen[0] - point[0]) * (screen[0] - point[0]) + (screen[1] - point[1]) * (screen[1] - point[1]) <= limit * limit) return true;
        } else if (i > layer.parts[p]) {
          var previous = screenPoint(origin[0] + coords[2 * i - 2] * scale, origin[1] + coords[2 * i - 1] * scale, metrics);
          if (pointSegmentDistanceSquared(screen[0], screen[1], previous[0], previous[1], point[0], point[1]) <= limit * limit) return true;
        }
      }
    }
    return false;
  }

  function cloneProperties(properties) {
    var result = {};
    for (var key in properties) result[key] = properties[key];
    return result;
  }

  function projectedCoordinate(coords, index, origin, scale, metrics) {
    return map.unproject(screenPoint(origin[0] + coords[2 * index] * scale, origin[1] + coords[2 * index + 1] * scale, metrics));
  }

  function ringArea(coords, start, end) {
    var area = 0;
    for (var i = start; i < end; i++) {
      var j = i + 1 < end ? i + 1 : start;
      area += coords[2 * i] * coords[2 * j + 1] - coords[2 * j] * coords[2 * i + 1];
    }
    return area;
  }

  function featureGeometry(feature, origin, scale, metrics) {
    var layer = feature._layer;
    var coords = layer.coords;
    var parts = layer.parts;
    var result = [];
    var p;
    var i;
    if (feature.type === 1) {
      for (i = parts[feature._partStart]; i < parts[feature._partEnd]; i++) result.push(projectedCoordinate(coords, i, origin, scale, metrics));
      return result.length === 1 ? { type: 'Point', coordinates: result[0] } : { type: 'MultiPoint', coordinates: result };
    }
    if (feature.type === 2) {
      for (p = feature._partStart; p < feature._partEnd; p++) {
        var line = [];
        for (i = parts[p]; i < parts[p + 1]; i++) line.push(projectedCoordinate(coords, i, origin, scale, metrics));
        if (line.length) result.push(line);
      }
      return result.length === 1 ? { type: 'LineString', coordinates: result[0] } : { type: 'MultiLineString', coordinates: result };
    }
    var current = null;
    var outerSign = 0;
    for (p = feature._partStart; p < feature._partEnd; p++) {
      if (parts[p + 1] - parts[p] < 3) continue;
      var area = ringArea(coords, parts[p], parts[p + 1]);
      var sign = area < 0 ? -1 : 1;
      if (!outerSign && area) outerSign = sign;
      var ring = [];
      for (i = parts[p]; i < parts[p + 1]; i++) ring.push(projectedCoordinate(coords, i, origin, scale, metrics));
      ring.push(ring[0].slice());
      if (!current || sign === outerSign) {
        current = [ring];
        result.push(current);
      } else current.push(ring);
    }
    return result.length === 1 ? { type: 'Polygon', coordinates: result[0] } : { type: 'MultiPolygon', coordinates: result };
  }

  function queryResult(feature, sourceLayer, descriptor, instruction, origin, scale, metrics) {
    const { style, primarySourceID } = current();
    var layer = {
      id: descriptor && descriptor.id != null ? String(descriptor.id) : sourceLayer,
      type: descriptor && descriptor.type ? descriptor.type : instruction.type,
      'source-layer': sourceLayer
    };
    var geojson = descriptor && descriptor.geojson;
    if (geojson) delete layer['source-layer'];
    return {
      type: 'Feature',
      id: feature.id,
      properties: cloneProperties(feature.properties),
      geometry: featureGeometry(feature, origin, scale, metrics),
      source: geojson || (descriptor && descriptor.source) || (typeof style !== 'function' && style.report ? style.report.source : undefined),
      sourceLayer: geojson ? undefined : sourceLayer,
      layer: layer,
      state: feature.id == null ? {} : cloneStyleValue(featureStates.get(stateKey(geojson || (descriptor && descriptor.source) || primarySourceID, geojson ? '' : sourceLayer, feature.id)) || {}, 0)
    };
  }

  // MapLibre's querySourceFeatures(sourceId, { sourceLayer, filter }): the
  // features of a source's loaded tiles that the current view uses, as
  // GeoJSON in longitude/latitude. Features cut by tile edges appear once
  // per tile, as in MapLibre; ids are not merged.
  function querySourceFeatures(sourceId, settings) {
    const { destroyed, geojsonSources, primarySourceID, extraVectors, cache, needed } = current();
    settings = settings || {};
    if (destroyed) return [];
    var results = [];
    var filter = settings.filter != null ? { filter: compileCondition(settings.filter, 0, Object.create(null)) } : null;
    if (own(geojsonSources, sourceId)) {
      var source = geojsonSources[sourceId];
      var zoom = source.clusters ? geojsonClusterZoom(source) : Math.floor(mapMetrics().styleZoom + 1e-9);
      if (source.clusters) {
        var items = source.clusters.levels[zoom];
        for (var c = 0; c < items.length; c++) {
          var item = items[c];
          if (filter && !passesFilter(filter, zoom, item)) continue;
          if (item.cluster) results.push(clusterFeature(item.cluster));
          else if (item.original) results.push(cloneStyleValue(item.original, 0));
        }
        return results;
      }
      var data = source.data;
      var list = data && data.type === 'FeatureCollection' ? data.features : data && data.type === 'Feature' ? [data] : [];
      for (var g = 0; g < list.length; g++) {
        var feature = list[g];
        if (filter) {
          if (!feature) continue;
          var geometry = feature.geometry;
          var type = geometry ? GEOMETRY_TYPES.indexOf(geometry.type.replace(/^Multi/, '')) : 0;
          if (!passesFilter(filter, zoom, { type: type, id: feature.id, properties: feature.properties || {} })) continue;
        }
        results.push(cloneStyleValue(feature, 0));
      }
      return results;
    }
    var id = sourceId === primarySourceID ? primarySourceID : own(extraVectors, sourceId) ? sourceId : undefined;
    if (id === undefined) return [];
    for (var key in cache) {
      var entry = cache[key];
      if (entry.sourceId !== id || !needed[key]) continue;
      var count = Math.pow(2, entry.z);
      for (var l = 0; l < entry.data.layers.length; l++) {
        var layer = entry.data.layers[l];
        if (settings.sourceLayer != null && layer.name !== settings.sourceLayer) continue;
        for (var f = 0; f < layer.features.length; f++) {
          var feature = layer.features[f];
          if (filter && !passesFilter(filter, entry.z, feature)) continue;
          var origin = [entry.x / count, entry.y / count, 1 / count];
          results.push({
            type: 'Feature', id: feature.id, properties: cloneProperties(feature.properties),
            geometry: sourceGeometry(feature, origin, 1 / count / layer.extent),
            source: sourceId, sourceLayer: layer.name
          });
        }
      }
    }
    return results;
  }

  // Tile units to longitude/latitude for querySourceFeatures().
  function sourceGeometry(feature, origin, scale) {
    var layer = feature._layer;
    var coords = layer.coords;
    var parts = layer.parts;
    function at(i) { return lonLatOfWorld(origin[0] + coords[2 * i] * scale, origin[1] + coords[2 * i + 1] * scale); }
    var result = [];
    var p;
    var i;
    if (feature.type === 1) {
      for (i = parts[feature._partStart]; i < parts[feature._partEnd]; i++) result.push(at(i));
      return result.length === 1 ? { type: 'Point', coordinates: result[0] } : { type: 'MultiPoint', coordinates: result };
    }
    for (p = feature._partStart; p < feature._partEnd; p++) {
      var line = [];
      for (i = parts[p]; i < parts[p + 1]; i++) line.push(at(i));
      if (feature.type === 3 && line.length) line.push(line[0].slice());
      if (line.length) result.push(line);
    }
    if (feature.type === 2) return result.length === 1 ? { type: 'LineString', coordinates: result[0] } : { type: 'MultiLineString', coordinates: result };
    return { type: 'Polygon', coordinates: result };
  }

  // MapLibre's query geometry: nothing (the whole view), a point, or a box
  // given by two corner points. Returns the box or null for a point.
  function queryBox(geometry, metrics) {
    if (geometry === undefined) return { x0: 0, y0: 0, x1: metrics.width, y1: metrics.height };
    if (!Array.isArray(geometry) || geometry.length !== 2 || typeof geometry[0] !== 'object' || geometry[0] === null) return null;
    var a = queryPoint(geometry[0]);
    var b = queryPoint(geometry[1]);
    if (!a || !b) return null;
    return { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
  }

  // Liang-Barsky: does the segment touch the rectangle?
  function segmentInBox(ax, ay, bx, by, x0, y0, x1, y1) {
    var t0 = 0;
    var t1 = 1;
    var dx = bx - ax;
    var dy = by - ay;
    var p = [-dx, dx, -dy, dy];
    var q = [ax - x0, x1 - ax, ay - y0, y1 - ay];
    for (var i = 0; i < 4; i++) {
      if (!p[i]) { if (q[i] < 0) return false; continue; }
      var t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
      else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
    return true;
  }

  // A feature against a screen box: any vertex or edge inside it, or (for
  // areas) the box inside the area. Lines and circles count their width.
  function featureInBox(feature, instruction, box, radius, origin, scale, metrics) {
    if (!instructionPainted(instruction)) return false;
    var type = instruction.type;
    var reach = radius + (type === 'line' ? instruction.width / 2 : type === 'circle' ? instruction.radius + (instruction.strokeWidth || 0) / 2 : 0);
    var x0 = box.x0 - reach;
    var y0 = box.y0 - reach;
    var x1 = box.x1 + reach;
    var y1 = box.y1 + reach;
    var layer = feature._layer;
    var coords = layer.coords;
    var area = type === 'fill' || type === 'fill-extrusion';
    var edges = area || type === 'line';
    for (var p = feature._partStart; p < feature._partEnd; p++) {
      var start = layer.parts[p];
      var end = layer.parts[p + 1];
      var first = null;
      var previous = null;
      for (var i = start; i < end; i++) {
        var point = screenPoint(origin[0] + coords[2 * i] * scale, origin[1] + coords[2 * i + 1] * scale, metrics);
        if (point[0] >= x0 && point[0] <= x1 && point[1] >= y0 && point[1] <= y1) return true;
        if (edges && previous && segmentInBox(previous[0], previous[1], point[0], point[1], x0, y0, x1, y1)) return true;
        if (!first) first = point;
        previous = point;
      }
      if (area && first && previous && segmentInBox(previous[0], previous[1], first[0], first[1], x0, y0, x1, y1)) return true;
    }
    if (area) {
      var centre = rawQueryPoint([(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2], metrics);
      return containsPolygon(feature, centre[0], centre[1], origin, scale);
    }
    return false;
  }

  // Returns fresh MapLibre-shaped feature snapshots for the geometry
  // painted into the last frame: queryRenderedFeatures(), (options),
  // (point, options) or ([corner, corner], options). It intentionally
  // exposes neither a full source registry nor tile cache internals.
  function queryRenderedFeatures(geometry, options) {
    const { destroyed, rendered, style, cache } = current();
    if (geometry && typeof geometry === 'object' && !Array.isArray(geometry) && !isFinite(+geometry.x) && options === undefined) {
      options = geometry;
      geometry = undefined;
    }
    if (destroyed || !rendered) return [];
    var query = queryOptions(options);
    var metrics = rendered.metrics;
    var box = queryBox(geometry, metrics);
    var hits;
    if (box) {
      hits = function (feature, instruction, origin, scale) { return featureInBox(feature, instruction, box, query.radius, origin, scale, metrics); };
    } else {
      var point = queryPoint(geometry);
      if (!point) return [];
      var raw = rawQueryPoint(point, metrics);
      hits = function (feature, instruction, origin, scale) { return featureHit(feature, instruction, raw, query.radius, origin, scale, metrics); };
      box = { x0: point[0], y0: point[1], x1: point[0], y1: point[1] };
    }
    function partHit(part) {
      return part.maxX >= box.x0 - query.radius && part.minX <= box.x1 + query.radius &&
        part.maxY >= box.y0 - query.radius && part.minY <= box.y1 + query.radius;
    }
    function callbackHit(feature, origin) {
      // A wrapped tile can place the same feature at several origins.
      var symbols = rendered.symbols && rendered.symbols.get(feature);
      if (symbols) for (var i = 0; i < symbols.length; i++) {
        if (symbols[i].origin[0] === origin[0] && symbols[i].parts.some(partHit)) return true;
      }
      return false;
    }
    function accepted(feature) {
      return !query.filter || passesFilter(query.filter, metrics.styleZoom, feature);
    }
    var results = [];
    var p;
    var entry;
    var origin;
    var scale;
    var f;
    var feature;
    for (var level = rendered.levels.length - 1; level >= 0; level--) {
      var plans = rendered.levels[level];
      if (typeof style === 'function') {
        for (p = plans.length - 1; p >= 0; p--) {
          entry = cache[sourceKey(plans[p].sourceId, plans[p].z, plans[p].x, plans[p].y)];
          if (!entry) continue;
          origin = tileOrigin(plans[p], metrics);
          for (var l = entry.data.layers.length - 1; l >= 0; l--) {
            var sourceLayer = entry.data.layers[l];
            // Function styles have no declarative id; expose their source
            // layer as the stable query id returned by queryResult().
            if (query.layers && !query.layers[sourceLayer.name]) continue;
            scale = origin[2] / sourceLayer.extent;
            for (f = sourceLayer.features.length - 1; f >= 0; f--) {
              feature = sourceLayer.features[f];
              if (!accepted(feature)) continue;
              var instructions = callbackInstructions(style(sourceLayer.name, feature, metrics.zoom), feature, metrics.zoom);
              for (var i = instructions.length - 1; i >= 0; i--) {
                if (instructions[i].type === 'symbol' ? callbackHit(feature, origin) : hits(feature, instructions[i], origin, scale)) {
                  results.push(queryResult(feature, sourceLayer.name, null, instructions[i], origin, scale, metrics));
                  break;
                }
              }
            }
          }
        }
        continue;
      }
      for (var s = style.length - 1; s >= 0; s--) {
        var layer = style[s];
        if (layer.type === 'background' || rasterLayer(layer.type) || layer.type === 'heatmap' || !layerVisible(layer, zoomOf(layer, metrics)) || (query.layers && !query.layers[layer.id])) continue;
        var seen = new Set();
        if (layer.type === 'symbol') {
          if (level !== rendered.levels.length - 1 || !rendered.symbols) continue;
          var placed = rendered.symbols.get(layer) || [];
          for (f = placed.length - 1; f >= 0; f--) {
            var symbol = placed[f];
            feature = symbol.feature;
            var key = layer.geojson ? feature._properties : feature;
            if (seen.has(key) || !symbol.parts.some(partHit) || !accepted(feature)) continue;
            seen.add(key);
            results.push(queryResult(feature, feature._layer.name, layer, null, symbol.origin, symbol.origin[2] / feature._layer.extent, metrics));
          }
          continue;
        }
        for (p = plans.length - 1; p >= 0; p--) {
          entry = cache[sourceKey(plans[p].sourceId, plans[p].z, plans[p].x, plans[p].y)];
          if (!entry) continue;
          origin = tileOrigin(plans[p], metrics);
          var bucket = bucketFor(entry, layer);
          for (var g = bucket.length - 1; g >= 0; g--) {
            var group = bucket[g];
            var name = group.layer.name;
            var instruction = groupInstruction(group, layer, zoomOf(layer, metrics));
            scale = origin[2] / group.layer.extent;
            for (f = group.features.length - 1; f >= 0; f--) {
              var hit = group.features[f];
              // Tile copies of one GeoJSON feature share its properties.
              if (layer.geojson && seen.has(hit._properties)) continue;
              if (!accepted(hit)) continue;
              if (hits(hit, instruction, origin, scale)) {
                if (layer.geojson) seen.add(hit._properties);
                results.push(queryResult(hit, name, layer, instruction, origin, scale, metrics));
              }
            }
          }
        }
      }
    }
    return results;
  }
  return { querySourceFeatures, queryRenderedFeatures };
}

export { createQueries };
