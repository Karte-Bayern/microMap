'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('../bench/heatmap-fixture.cjs');
const defaultPalette = ['#2563eb', '#06b6d4', '#84cc16', '#facc15', '#ef4444'];

// Original per-pixel interpolation, including Uint8ClampedArray rounding.
function expected(palette, opacity) {
  const colors = palette.map(hex => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16)));
  const result = new Uint8ClampedArray(256 * 4);
  for (let alpha = 1; alpha < 256; alpha++) {
    const position = alpha / 255 * (colors.length - 1);
    const lower = Math.min(colors.length - 2, Math.floor(position));
    const fraction = position - lower;
    for (let c = 0; c < 3; c++) result[alpha * 4 + c] = colors[lower][c] * (1 - fraction) + colors[lower + 1][c] * fraction;
    result[alpha * 4 + 3] = Math.round(alpha * opacity);
  }
  return result;
}

for (const file of ['microMap.heatmap.js', 'microMap.heatmap.min.js']) {
  test(file + ': sparse heatmaps bound readback, clip edges and skip empty frames', t => {
    const scene = fixture(require('../lib/' + file), 800, 600, { radius: 10, cellSize: 4, intensity: 0.1,
      data: [{ coordinates: [401, 300] }, { coordinates: [402, 303], weight: 2 }] });
    t.after(() => scene.destroy());
    scene.draw();
    assert.deepEqual(scene.reads, [[392, 292, 20, 20]]);
    assert.deepEqual(scene.writes, [[392, 292]]);
    assert.equal(scene.stamps.length, 1);
    assert.ok(Math.abs(scene.stamps[0][2] - .3) < 1e-10);
    scene.layer.setData([{ coordinates: [-2, 1] }]);
    scene.draw();
    assert.deepEqual(scene.reads.at(-1), [0, 0, 8, 12]);
    scene.layer.setData([{ coordinates: [805, 607] }]);
    scene.draw();
    assert.deepEqual(scene.reads.at(-1), [796, 596, 4, 4]);
    scene.layer.setTimeRange([0, 1]);
    assert.equal(scene.draw(), undefined);
    assert.equal(scene.reads.length, 3);
  });
  test(file + ': every density byte retains exact colors across paint updates', () => {
    const scene = fixture(require('../lib/' + file));
    try {
      assert.deepEqual(scene.draw(), expected(defaultPalette, 0.85));
      for (const palette of [
        ['#010203', '#fefdfc'],
        ['#000000', '#123456', '#ffffff'],
        Array.from({ length: 16 }, (_, i) => '#' + (i * 0x111111).toString(16).padStart(6, '0'))
      ]) {
        scene.layer.setPaint({ palette, opacity: 0.37 });
        assert.deepEqual(scene.draw(), expected(palette, 0.37));
        scene.layer.setPaint({ opacity: 1 });
        assert.deepEqual(scene.draw(), expected(palette, 1));
        scene.layer.setPaint({ radius: 42 });
        assert.deepEqual(scene.draw(), expected(palette, 1));
        assert.throws(() => scene.layer.setPaint({ palette: ['bad'] }));
        assert.deepEqual(scene.draw(), expected(palette, 1));
      }
      scene.layer.setPaint({ opacity: 0 });
      scene.draw();
      scene.layer.setPaint({ palette: defaultPalette, opacity: 0.85 });
      assert.deepEqual(scene.draw(), expected(defaultPalette, 0.85));
    } finally { scene.destroy(); }
  });
}
