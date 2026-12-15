// Run with node --expose-gc bench/geojson-source.mjs [path-to-other-checkout].
// Exercise the same source updates as setData, setDataAsync and a URL load.
// Use a real worker thread and a fixed JSON response. No network or drawing.
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!isMainThread) {
  const { workerMessage } = await import(workerData);
  parentPort.on('message', data => {
    const { message, transfer } = workerMessage(data);
    parentPort.postMessage(message, transfer);
  });
} else {
  globalThis.Worker = class extends Worker {
    constructor(url) { super(new URL(import.meta.url), { workerData: url }); }
    addEventListener(name, fn) { this.on(name, data => fn({ data })); }
  };
  const root = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + '/') : new URL('../', import.meta.url);
  const workerURL = new URL('src/vector/worker.mjs', root).href;
  const { decoderPool, releasePool } = await import(workerURL);
  const { geoJSONSource } = await import(new URL('src/vector/sources.mjs', root));
  const size = 20000;
  let seed = 1234567;
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const input = { type: 'FeatureCollection', features: Array.from({ length: size }, (_, id) => ({
    type: 'Feature', id, properties: { label: 'feature ' + id, kind: id % 20 },
    geometry: { type: 'Point', coordinates: [next() * 300 - 150, next() * 140 - 70] }
  })) };
  const json = JSON.stringify(input);
  const fetchData = async () => ({ ok: true, text: async () => json });
  const pool = decoderPool(workerURL);
  try {
    for (const mode of ['setData', 'setDataAsync', 'URL']) {
      const runs = [];
      for (let i = 0; i < 12; i++) {
        const source = geoJSONSource({}, size, size, () => {});
        global.gc?.();
        const start = performance.now();
        if (mode === 'setData') source.set(input);
        else if (mode === 'setDataAsync') await source.load(input, pool);
        else await source.load('/points', pool, fetchData);
        if (i >= 3) runs.push(performance.now() - start);
        assert.equal(pool.failed, false);
        assert.equal(source.features.length, size);
        assert.equal(source.features[size - 1].properties.label, 'feature ' + (size - 1));
        assert.equal(source.data.features[size - 1].id, size - 1);
        assert.equal(source.indexes[-1].order.length, size);
      }
      runs.sort((a, b) => a - b);
      console.log({ mode, points: size, medianMs: +runs[4].toFixed(2) });
    }
  } finally {
    releasePool(pool);
  }
}
