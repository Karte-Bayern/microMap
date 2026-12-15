import { newLayer, VectorFeature, decodeMVT, promote } from './decoder.mjs';
import { vectorError, root } from './util.mjs';
import { projectGeoJSON, unpackPoints } from './geojson.mjs';
import { buildIndex } from './spatial-index.mjs';
import { clusterSource } from './clustering.mjs';

export function prepareGeoJSON(job) {
  const data = job.text ? JSON.parse(job.data) : job.data;
  const features = projectGeoJSON(data, job.maxFeatures, job.maxCoordinates);
  // Cluster expressions and leaves see the same id as drawing and picking.
  // Never rewrite the source snapshot exposed by getData and getStyle.
  if (job.promoteId != null) for (const feature of features) {
    promote(feature, job.promoteId);
    if (job.cluster && feature.original && feature.id != null) feature.original = { ...feature.original, id: feature.id };
  }
  const clusters = job.cluster ? clusterSource(features, job.cluster) : null;
  return { data, features, clusters, indexes: clusters ? {} : { '-1': buildIndex(features) } };
}

// ---- Worker decoding ------------------------------------------------------
// A decoded tile crosses the worker boundary as its typed arrays (moved,
// not copied) plus a small feature table; features are rebuilt around
// them. The worker runs this same file, recognised by its worker name, so
// no blob: URL or separate worker file is needed.
var WORKER_NAME = 'micromap-vector-decoder';

function packTile(tile) {
  var transfer = [];
  var layers = [];
  for (var l = 0; l < tile.layers.length; l++) {
    var layer = tile.layers[l];
    var count = layer.features.length;
    var ids = new Array(count);
    var types = new Uint8Array(count);
    var ranges = new Uint32Array(count * 4);
    for (var i = 0; i < count; i++) {
      var feature = layer.features[i];
      ids[i] = feature.id;
      types[i] = feature.type;
      ranges[4 * i] = feature._tagStart;
      ranges[4 * i + 1] = feature._tagEnd;
      ranges[4 * i + 2] = feature._partStart;
      ranges[4 * i + 3] = feature._partEnd;
    }
    transfer.push(layer.tags.buffer, layer.parts.buffer, layer.coords.buffer, types.buffer, ranges.buffer);
    layers.push({
      name: layer.name, extent: layer.extent, version: layer.version, keys: layer.keys, values: layer.values,
      tags: layer.tags, parts: layer.parts, coords: layer.coords, ids: ids, types: types, ranges: ranges
    });
  }
  return { layers: layers, transfer: transfer };
}

function unpackTile(packed) {
  if (!Array.isArray(packed)) throw vectorError('invalid worker response');
  var layers = [];
  for (var l = 0; l < packed.length; l++) {
    var value = packed[l];
    var layer = newLayer(value.name, value.extent, value.version, value.keys, value.values);
    layer.tags = value.tags;
    layer.parts = value.parts;
    layer.coords = value.coords;
    var ranges = value.ranges;
    for (var i = 0; i < value.types.length; i++) {
      layer.features.push(new VectorFeature(layer, value.ids[i], value.types[i], ranges[4 * i], ranges[4 * i + 1], ranges[4 * i + 2], ranges[4 * i + 3]));
    }
    layers.push(layer);
  }
  return { layers: layers };
}

function workerMessage(data) {
  data = data || {};
  try {
    if (data.geojson) {
      const source = prepareGeoJSON(data.geojson);
      const index = source.indexes[-1];
      const transfer = index ? [index.order.buffer, index.bounds.buffer] : [];
      // Only a new client opts into this wire format. Keep workerMessage()
      // and the responses handled by older clients unchanged.
      if (data.compact) source.promoteId = data.geojson.promoteId;
      const items = source.features, list = source.data.features;
      if (data.compact && index && source.data.type === 'FeatureCollection' && list.length === items.length &&
          items.every((f, i) => f.original === list[i] && f.type === 1 && f.parts.length === 1)) {
        const xy = new Float64Array(items.length * 2);
        for (let i = 0; i < items.length; i++) xy.set(items[i].parts[0], i * 2);
        transfer.push(xy.buffer);
        source.features = xy;
        if (!data.geojson.text) source.data = null;
      }
      return { message: { id: data.id, source }, transfer };
    }
    var packed = packTile(decodeMVT(data.buffer, data.limits));
    return { message: { id: data.id, layers: packed.layers }, transfer: packed.transfer };
  } catch (error) {
    return { message: { id: data.id, error: String(error && error.message || error) }, transfer: [] };
  }
}

var DECODE_LIMITS = ['maxTileBytes', 'maxLayers', 'maxFeatures', 'maxTags', 'maxCommands'];
var decoderPools = new Map();

// One shared worker per script URL, used by every vector layer of a page.
// If it cannot start or fails, its jobs and all later ones decode on the
// main thread, so a strict CSP or a file:// page still renders.
function decoderPool(url) {
  var pool = decoderPools.get(url);
  if (pool) {
    pool.users++;
    return pool;
  }
  pool = { url: url, worker: null, jobs: new Map(), next: 1, users: 1, failed: false };
  decoderPools.set(url, pool);
  try {
    pool.worker = new root.Worker(url, { name: WORKER_NAME });
    pool.worker.addEventListener('message', function (event) {
      var data = event.data || {};
      var job = pool.jobs.get(data.id);
      if (!job) return;
      pool.jobs.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else {
        try {
          // Older standalone scripts decode only MVT or omit promoteId.
          // Keep the worker active for any jobs it does understand.
          if (job.geojson && !data.source) pool.mvtOnly = true;
          if (job.geojson && (!data.source || (job.geojson.promoteId != null && data.source.promoteId == null))) job.resolve(job.fallback());
          else job.resolve(job.geojson ? data.source : unpackTile(data.layers));
        } catch (error) {
          job.reject(error);
        }
      }
    });
    pool.worker.addEventListener('error', function () { failPool(pool); });
    pool.worker.addEventListener('messageerror', function () { failPool(pool); });
  } catch (error) {
    pool.failed = true;
  }
  return pool;
}

function failPool(pool) {
  if (pool.failed) return;
  pool.failed = true;
  if (pool.worker) pool.worker.terminate();
  pool.jobs.forEach(function (job) {
    try {
      job.resolve(job.fallback());
    } catch (error) {
      job.reject(error);
    }
  });
  pool.jobs.clear();
}

function releasePool(pool) {
  if (!pool || --pool.users > 0) return;
  if (pool.worker) pool.worker.terminate();
  pool.jobs.forEach(job => job.reject(vectorError('worker released')));
  pool.jobs.clear();
  decoderPools.delete(pool.url);
}

function decodeWith(pool, buffer, options) {
  var limits = {};
  for (var i = 0; i < DECODE_LIMITS.length; i++) if (options[DECODE_LIMITS[i]] != null) limits[DECODE_LIMITS[i]] = options[DECODE_LIMITS[i]];
  return dispatch(pool, { buffer, limits }, () => decodeMVT(buffer, limits));
}

export async function prepareWith(pool, geojson) {
  if (!pool || pool.failed || pool.mvtOnly) return prepareGeoJSON(geojson);
  const source = await dispatch(pool, { geojson, compact: true }, () => prepareGeoJSON(geojson));
  if (source.features instanceof Float64Array) {
    if (!source.data) source.data = geojson.data;
    source.features = unpackPoints(source.data, source.features, geojson.promoteId);
  }
  return source;
}

function dispatch(pool, payload, fallback) {
  return new Promise(function (resolve, reject) {
    if (!pool || pool.failed) {
      resolve(fallback());
      return;
    }
    var id = payload.id = pool.next++;
    // The buffer is copied, not moved, so a failing worker can fall back.
    pool.jobs.set(id, { resolve, reject, fallback, geojson: payload.geojson });
    try { pool.worker.postMessage(payload); }
    catch (error) {
      pool.jobs.delete(id);
      resolve(fallback());
    }
  });
}

// The script URL this file was loaded from, when it is the standalone
// vector bundle or the all-in-one micromap bundle (not an application
// bundle, which must not run in a worker).
var scriptURL = null;
try {
  var currentScript = root.document && root.document.currentScript;
  if (currentScript && /(microMap\.vector|\/micromap)(\.min)?\.js([?#]|$)/.test(currentScript.src || '')) scriptURL = currentScript.src;
} catch (error) {
  scriptURL = null;
}

export { scriptURL, decoderPool, decodeWith, releasePool, workerMessage, WORKER_NAME };
