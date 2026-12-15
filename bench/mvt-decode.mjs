// Run with an optional path to another release's microMap.vector.js.
// Generate the exact same tile outside the timed section, with a mix of
// single- and multi-byte deltas and 32- to 48-bit feature identifiers.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { decodeMVT } = require(process.argv[2] ? resolve(process.argv[2]) : '../lib/microMap.vector.js');
function integer(n) {
  const values = [];
  while (n >= 128) {
    values.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  values.push(n);
  return values;
}
function bytes(tag, payload) {
  return [tag, ...integer(payload.length), ...payload];
}
function sample(count, segments) {
  const layer = [...bytes(10, Buffer.from('roads')), ...bytes(26, Buffer.from('class')),
    ...bytes(34, bytes(10, Buffer.from('primary'))), 40, 128, 32, 120, 2];
  for (let i = 0; i < count; i++) {
    const commands = [9, ...integer((i * 34) % 8192), ...integer((i * 82) % 8192)];
    if (segments) {
      commands.push(...integer(segments * 8 + 2));
      for (let j = 0; j < segments; j++) commands.push(...integer(j % 2 ? 257 : 258), 2);
    }
    layer.push(...bytes(18, [8, ...integer(2 ** (32 + i % 16) + i), 18, 2, 0, 0,
      24, segments ? 2 : 1, ...bytes(34, commands)]));
  }
  return Uint8Array.from(bytes(26, layer));
}
for (const [count, segments] of [[12000, 0], [3000, 48]]) {
  const tile = sample(count, segments);
  const runs = [];
  for (let i = 0; i < 40; i++) {
    const start = performance.now();
    const [layer] = decodeMVT(tile).layers;
    if (i >= 10) runs.push(performance.now() - start);
    assert.equal(layer.features.length, count);
    assert.equal(layer.features[count - 1].id, 2 ** (32 + (count - 1) % 16) + count - 1);
    assert.equal(layer.features[0].properties.class, 'primary');
    assert.equal(layer.coords.length, 2 * count * (segments + 1));
  }
  runs.sort((a, b) => a - b);
  console.log({ count, segments, bytes: tile.length,
    medianMs: +((runs[14] + runs[15]) / 2).toFixed(3), p95Ms: +runs[28].toFixed(3) });
}
