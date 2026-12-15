import { clamp, finite } from './util.mjs';
import { styleError, compileExpression } from './expressions.mjs';
import { evalContext, cloneStyleValue } from './style.mjs';

// ---- Point clustering ----------------------------------------------------
// Like supercluster (MapLibre's GeoJSON clustering): from clusterMaxZoom
// down to zoom 0, each level greedily merges the points of the level
// above that lie within clusterRadius (in 512px-tile pixels) into a
// weighted centroid. Tiles show the level of their zoom.
var CLUSTER_REDUCERS = {
  '+': function (a, b) { return a + b; }, '*': function (a, b) { return a * b; },
  max: function (a, b) { return Math.max(a, b); }, min: function (a, b) { return Math.min(a, b); },
  all: function (a, b) { return !!a && !!b; }, any: function (a, b) { return !!a || !!b; }
};

function abbreviate(count) {
  return count >= 10000 ? Math.round(count / 1000) + 'k' : count >= 1000 ? Math.round(count / 100) / 10 + 'k' : String(count);
}

// GeoJSON keeps every zoom level for cluster queries. A decoded MVT tile
// needs only its own level, so stop there after building finer levels.
function clusterSource(features, settings, minZoom) {
  var maxZoom = clamp(Math.floor(finite(settings.clusterMaxZoom, 14)), 0, 24);
  var radius = Math.max(0, finite(settings.clusterRadius, 50));
  var minPoints = Math.max(2, Math.floor(finite(settings.clusterMinPoints, 2)));
  var reducers = [];
  var definitions = settings.clusterProperties || {};
  for (var name in definitions) {
    var definition = definitions[name];
    if (!Array.isArray(definition) || definition.length < 2) continue;
    var operator = Array.isArray(definition[0]) ? definition[0][0] : definition[0];
    var reduce = CLUSTER_REDUCERS[operator];
    if (!reduce) throw styleError('unsupported clusterProperties operator ' + String(operator));
    reducers.push({ name: name, reduce: reduce, map: compileExpression(definition[1], 0, null) });
  }
  var others = [];
  var points = [];
  for (var f = 0; f < features.length; f++) {
    var item = features[f];
    if (item.type !== 1 || item.parts.length !== 1 || item.parts[0].length !== 2) { others.push(item); continue; }
    var values = {};
    for (var r = 0; r < reducers.length; r++) {
      evalContext.zoom = 0;
      evalContext.feature = { type: 1, id: item.id, properties: item.properties, _properties: item.properties };
      try { values[reducers[r].name] = reducers[r].map.fn(evalContext); } catch (error) { values[reducers[r].name] = null; }
    }
    points.push({ x: item.parts[0][0], y: item.parts[0][1], count: 1, item: item, values: values, children: null, zoom: Infinity });
  }
  var clusters = new Map();
  var nextId = 1;
  var levels = [];
  levels[maxZoom + 1] = points;
  for (var z = maxZoom; z >= (minZoom || 0); z--) {
    var input = levels[z + 1];
    var reach = radius / (512 * Math.pow(2, z));
    var grid = new Map();
    var cell = reach || 1;
    var i;
    for (i = 0; i < input.length; i++) {
      var key = Math.floor(input[i].x / cell) + ',' + Math.floor(input[i].y / cell);
      (grid.get(key) || grid.set(key, []).get(key)).push(i);
    }
    var used = new Uint8Array(input.length);
    var output = [];
    for (i = 0; i < input.length; i++) {
      if (used[i]) continue;
      var point = input[i];
      used[i] = 1;
      var near = [];
      var gx = Math.floor(point.x / cell);
      var gy = Math.floor(point.y / cell);
      for (var dx = -1; dx <= 1 && reach; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          var list = grid.get((gx + dx) + ',' + (gy + dy));
          if (!list) continue;
          for (var n = 0; n < list.length; n++) {
            var other = input[list[n]];
            if (used[list[n]]) continue;
            if ((other.x - point.x) * (other.x - point.x) + (other.y - point.y) * (other.y - point.y) <= reach * reach) near.push(list[n]);
          }
        }
      }
      var total = point.count;
      for (n = 0; n < near.length; n++) total += input[near[n]].count;
      if (total < minPoints || !near.length) { output.push(point); continue; }
      var cluster = { x: point.x * point.count, y: point.y * point.count, count: total, item: null, values: {}, children: [point], zoom: z, id: nextId++ };
      for (r = 0; r < reducers.length; r++) cluster.values[reducers[r].name] = point.values[reducers[r].name];
      for (n = 0; n < near.length; n++) {
        var member = input[near[n]];
        used[near[n]] = 1;
        cluster.x += member.x * member.count;
        cluster.y += member.y * member.count;
        cluster.children.push(member);
        for (r = 0; r < reducers.length; r++) cluster.values[reducers[r].name] = reducers[r].reduce(cluster.values[reducers[r].name], member.values[reducers[r].name]);
      }
      cluster.x /= total;
      cluster.y /= total;
      var properties = Object.create(null);
      for (var v in cluster.values) properties[v] = cluster.values[v];
      properties.cluster = true;
      properties.cluster_id = cluster.id;
      properties.point_count = total;
      properties.point_count_abbreviated = abbreviate(total);
      cluster.item = { id: cluster.id, type: 1, properties: properties, parts: [new Float64Array([cluster.x, cluster.y])], bbox: [cluster.x, cluster.y, cluster.x, cluster.y], cluster: cluster };
      clusters.set(cluster.id, cluster);
      output.push(cluster);
    }
    levels[z] = output;
  }
  return { maxZoom: maxZoom, others: others, clusters: clusters, levels: levels.map(function (level) {
    return level.map(function (entry) { return entry.item; }).concat(others);
  }) };
}
function lonLatOfWorld(x, y) {
  return [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI];
}

function clusterFeature(entry) {
  if (!entry.children) return cloneStyleValue(entry.item.original, 0);
  var properties = {};
  for (var key in entry.item.properties) properties[key] = entry.item.properties[key];
  return { type: 'Feature', id: entry.id, properties: properties, geometry: { type: 'Point', coordinates: lonLatOfWorld(entry.x, entry.y) } };
}

function clusterLeaves(entry, out) {
  if (!entry.children) out.push(entry);
  else for (var i = 0; i < entry.children.length; i++) clusterLeaves(entry.children[i], out);
  return out;
}
function clusterById(run, clusterId) {
  var cluster = run.clusters.get(+clusterId);
  if (!cluster) throw new Error('microMap.vector: no cluster with id ' + clusterId);
  return cluster;
}

export { clusterFeature, lonLatOfWorld, clusterSource, clusterById, clusterLeaves };
