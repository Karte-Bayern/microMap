import { styleError } from './expressions.mjs';
import { worldX, worldY, own } from './util.mjs';
import { cloneStyleValue } from './style.mjs';
import { newLayer, VectorFeature, promote } from './decoder.mjs';
import { buildIndex, candidates } from './spatial-index.mjs';

function propertiesOf(value) {
  var properties = Object.create(null);
  var source = value.properties;
  if (source && typeof source === 'object') {
    for (var key in source) if (own(source, key)) properties[key] = cloneStyleValue(source[key], 1);
  }
  return properties;
}

// Compact point collections share one transferred coordinate buffer.
export function unpackPoints(data, coords, promoteId) {
  return data.features.map((value, i) => {
    const xy = coords.subarray(i * 2, i * 2 + 2);
    const feature = { id: value.id == null ? null : value.id, type: 1, properties: propertiesOf(value),
      parts: [xy], bbox: [xy[0], xy[1], xy[0], xy[1]], original: value };
    if (promoteId != null) promote(feature, promoteId);
    return feature;
  });
}

function projectGeoJSON(data, maxGeoJSONFeatures, maxGeoJSONCoordinates) {
  var features = [];
  var budget = { coordinates: 0 };
  function add(geometry, id, properties) {
    if (!geometry || typeof geometry !== 'object') return;
    var type = geometry.type;
    var coordinates = geometry.coordinates;
    var parts = [];
    var kind = 0;
    var bbox = [Infinity, Infinity, -Infinity, -Infinity];
    function part(positions, close) {
      if (kind !== 1 && !Array.isArray(positions)) throw styleError('GeoJSON coordinates must be arrays');
      var count = kind === 1 ? 1 : positions.length;
      if (close && count > 1 && positions[0][0] === positions[count - 1][0] && positions[0][1] === positions[count - 1][1]) count--;
      if ((budget.coordinates += count) > maxGeoJSONCoordinates) throw styleError('GeoJSON source has too many coordinates');
      var flat = new Float64Array(count * 2);
      for (var i = 0; i < count; i++) {
        var position = kind === 1 ? positions : positions[i];
        if (!position || !isFinite(+position[0]) || !isFinite(+position[1])) throw styleError('GeoJSON positions need finite coordinates');
        const x = flat[2 * i] = worldX(position[0]);
        const y = flat[2 * i + 1] = worldY(position[1]);
        bbox[0] = Math.min(bbox[0], x);
        bbox[1] = Math.min(bbox[1], y);
        bbox[2] = Math.max(bbox[2], x);
        bbox[3] = Math.max(bbox[3], y);
      }
      if (count) parts.push(flat);
    }
    var i;
    if (type === 'Point') { kind = 1; part(coordinates); }
    else if (type === 'MultiPoint') { kind = 1; for (i = 0; i < coordinates.length; i++) part(coordinates[i]); }
    else if (type === 'LineString') { kind = 2; part(coordinates); }
    else if (type === 'MultiLineString') { kind = 2; for (i = 0; i < coordinates.length; i++) part(coordinates[i]); }
    else if (type === 'Polygon') { kind = 3; for (i = 0; i < coordinates.length; i++) part(coordinates[i], true); }
    else if (type === 'MultiPolygon') { kind = 3; for (i = 0; i < coordinates.length; i++) for (var r = 0; r < coordinates[i].length; r++) part(coordinates[i][r], true); }
    else if (type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
      for (i = 0; i < geometry.geometries.length; i++) add(geometry.geometries[i], id, properties);
      return;
    } else throw styleError('unsupported GeoJSON geometry ' + String(type));
    if (!parts.length) return;
    if (features.length >= maxGeoJSONFeatures) throw styleError('GeoJSON source has too many features');
    features.push({ id: id, type: kind, properties: properties, parts: parts, bbox: bbox });
  }
  function feature(value) {
    var properties = propertiesOf(value);
    var before = features.length;
    add(value.geometry, value.id == null ? null : value.id, properties);
    for (var added = before; added < features.length; added++) features[added].original = value;
  }
  if (!data || typeof data !== 'object') throw styleError('GeoJSON source data must be an object');
  if (data.type === 'FeatureCollection') {
    if (!Array.isArray(data.features)) throw styleError('FeatureCollection.features must be an array');
    for (var f = 0; f < data.features.length; f++) if (data.features[f]) feature(data.features[f]);
  } else if (data.type === 'Feature') feature(data);
  else add(data, null, Object.create(null));
  return features;
}

function virtualLayer(entry, id, clusterZoom, source) {
  var cached = entry.virtual && entry.virtual[id];
  if (cached && cached.version === source.version && cached.clusterZoom === clusterZoom) return cached.layer;
  var count = Math.pow(2, entry.z);
  var items = source.clusters ? source.clusters.levels[clusterZoom] : source.features;
  var extent = 4096;
  var x0 = entry.x / count;
  var y0 = entry.y / count;
  var size = 1 / count;
  var pad = size / 8;
  // Only build indexes for cluster levels the user actually visits.
  if (source.indexes[clusterZoom] === undefined) source.indexes[clusterZoom] = buildIndex(items);
  const ids = candidates(source.indexes[clusterZoom], x0 - pad, y0 - pad, x0 + size + pad, y0 + size + pad);
  var layer = newLayer(id, extent, 2, [], []);
  var coords = [];
  var parts = [];
  for (var f = 0; f < (ids || items).length; f++) {
    var item = items[ids ? ids[f] : f];
    if (item.bbox[2] < x0 - pad || item.bbox[0] > x0 + size + pad || item.bbox[3] < y0 - pad || item.bbox[1] > y0 + size + pad) continue;
    var partStart = parts.length;
    for (var p = 0; p < item.parts.length; p++) {
      var flat = item.parts[p];
      parts.push(coords.length / 2);
      for (var i = 0; i < flat.length; i += 2) coords.push((flat[i] - x0) * count * extent, (flat[i + 1] - y0) * count * extent);
    }
    var feature = new VectorFeature(layer, item.id, item.type, 0, 0, partStart, parts.length);
    feature._properties = item.properties;
    layer.features.push(feature);
  }
  parts.push(coords.length / 2);
  layer.coords = new Float64Array(coords);
  layer.parts = new Uint32Array(parts);
  layer.tags = new Uint32Array(0);
  (entry.virtual || (entry.virtual = Object.create(null)))[id] = { version: source.version, clusterZoom: clusterZoom, layer: layer };
  return layer;
}

export { projectGeoJSON, virtualLayer };
