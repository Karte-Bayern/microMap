// CPU-only comparison of indexed and exhaustive tile selection on the same
// camera path. Include projection/index costs separately from repeated pans.
import assert from 'node:assert/strict';
import { buildIndex } from '../src/vector/spatial-index.mjs';
import { projectGeoJSON, virtualLayer } from '../src/vector/geojson.mjs';

const data = { type: 'FeatureCollection', features: Array.from({ length: 50000 }, (_, id) => ({
  type: 'Feature', id, properties: {}, geometry: { type: 'Point',
    coordinates: [(id * 73 % 250 - 125) * .03, (Math.floor(id / 250) - 100) * .03] }
})) };
let start = performance.now();
const features = projectGeoJSON(data, 50000, 50000);
const projectMs = performance.now() - start;
start = performance.now();
const grid = buildIndex(features);
const buildMs = performance.now() - start;
function pans(index) {
  const source = { version: 1, features, indexes: { '-1': index } };
  const time = [], result = [];
  for (let i = 0; i < 80; i++) {
    const tile = { z: 12, x: 2008 + i, y: 2048 };
    const before = performance.now();
    const layer = virtualLayer(tile, 'points', -1, source);
    if (i >= 10) time.push(performance.now() - before);
    result.push(layer.features.map(f => f.id));
  }
  time.sort((a, b) => a - b);
  return { result, median: (time[34] + time[35]) / 2, p95: time[66] };
}
const indexed = pans(grid), scan = pans(null);
assert.deepEqual(indexed.result, scan.result);
console.log({ features: features.length, projectMs, buildMs,
  indexedMs: [indexed.median, indexed.p95], scanMs: [scan.median, scan.p95] });
