'use strict';

// CPU cost of picking on an already rendered frame. No Canvas or network.
const assert = require('node:assert/strict');
const path = require('node:path');
const vector = require(process.argv[2] ? path.resolve(process.argv[2]) : '../lib/microMap.vector.js');
const context = new Proxy({}, { get: () => () => {} });
global.document = { createElement: () => ({ style: {}, setAttribute() {}, getContext: () => context }) };
const container = { clientWidth: 768, clientHeight: 512, appendChild() {}, removeChild() {} };
const camera = { center: [0, 0], worldSize: 4096, width: 768, height: 512, zoom: 3, bearing: 0, pitch: 0 };
const map = {
  getContainer: () => container, getCameraState: () => camera, getZoom: () => camera.zoom,
  on() { return this; }, off() { return this; }, unproject: ([x, y]) => [x, y]
};
const features = Array.from({ length: 20000 }, (_, id) => ({
  type: 'Feature', id, properties: { kind: id % 2 },
  geometry: { type: 'Point', coordinates: [(id % 200 - 100) * .3, (Math.floor(id / 200) - 50) * .4] }
}));
const layer = vector(map, { worker: false, tiles: false, style: {
  version: 8, sources: { points: { type: 'geojson', data: { type: 'FeatureCollection', features } } },
  layers: [{ id: 'p', source: 'points', type: 'circle', paint: { 'circle-radius': 2 } }]
} });
const deadline = Date.now() + 5000;
function measure() {
  if (!layer.areTilesLoaded() && Date.now() < deadline) return setTimeout(measure, 5);
  try {
    assert.ok(layer.areTilesLoaded());
    for (const filter of [undefined, ['==', ['get', 'kind'], 1]]) {
      let sum = 0;
      const runs = [];
      for (let i = 0; i < 110; i++) {
        const start = performance.now();
        const hits = layer.queryRenderedFeatures([60 + i * 6, 110 + i * 2], { filter });
        if (i >= 10) runs.push(performance.now() - start);
        for (const hit of hits) sum += hit.id;
      }
      assert.equal(sum, filter ? 3302488 : 6427222);
      runs.sort((a, b) => a - b);
      console.log({ filter: !!filter, medianMs: +((runs[49] + runs[50]) / 2).toFixed(3),
        p95Ms: +runs[94].toFixed(3), sum });
    }
  } finally { layer.destroy(); }
}
measure();
