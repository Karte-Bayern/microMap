import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, candidates } from '../src/vector/spatial-index.mjs';
import { projectGeoJSON, virtualLayer } from '../src/vector/geojson.mjs';
import { clusterSource } from '../src/vector/clustering.mjs';

function data() {
  const features = Array.from({ length: 8192 }, (_, id) => ({
    type: 'Feature', id, properties: { order: id }, geometry: {
      type: 'Point', coordinates: [((id * 73) % 128 - 64) * 2, Math.floor(id / 128) - 32]
    }
  }));
  features.splice(23, 0, {
    type: 'Feature', id: 9000, properties: {},
    geometry: { type: 'LineString', coordinates: [[-179, -40], [179, 40]] }
  }, {
    type: 'Feature', id: 9001, properties: {},
    geometry: { type: 'Polygon', coordinates: [[[-1,-1],[-1,1],[1,1],[1,-1],[-1,-1]]] }
  });
  return projectGeoJSON({ type: 'FeatureCollection', features }, 10000, 20000);
}

test('spatial candidates prune distant features without losing spanning shapes or changing draw order', () => {
  const items = data();
  const index = buildIndex(items);
  assert.equal(buildIndex(items.slice(0, 100)), null);
  assert.equal(candidates(index, -1, -1, 2, 2), null);
  assert.deepEqual(candidates(index, 2, 2, 3, 3), []);
  const ids = candidates(index, .499, .499, .501, .501);
  assert.ok(ids.length < items.length / 8, ids.length);
  assert.deepEqual(ids, [...new Set(ids)].sort((a, b) => a - b));
  assert.ok(ids.includes(23) && ids.includes(24));
  // Inclusive intersections at all sides of a cell.
  const [x,y] = items[320].bbox;
  assert.ok(candidates(index, x, y, x, y).includes(320));
});

test('indexed virtual tiles match a linear scan for points, lines, polygon edges and cluster levels', () => {
  const features = data();
  for (const clusters of [null, clusterSource(features, { clusterMaxZoom: 7 })]) {
    const source = { version: 1, features, indexes: {}, clusters };
    for (const zoom of clusters ? [4, 6, 8] : [-1]) {
      for (const z of [0, 3, 8]) {
        const half = Math.floor(2 ** z / 2);
        for (const [x, y] of [[half, half], [0, 0], [half - 1, half]]) {
          const indexed = virtualLayer({ z, x, y }, 'a', zoom, source);
          const scan = virtualLayer({ z, x, y }, 'a', zoom, { ...source, indexes: { [zoom]: null } });
          assert.deepEqual(indexed.features.map(f => f.id), scan.features.map(f => f.id));
          assert.deepEqual(indexed.coords, scan.coords);
          assert.deepEqual(indexed.parts, scan.parts);
        }
      }
    }
    assert.ok(source.indexes[clusters ? 8 : -1]);
  }
});
