'use strict';

// Canvas fixture with deterministic density bytes; no browser rasterisation.
module.exports = function fixture(heatmap, width = 256, height = 1, paint = {}) {
  const originals = new Map(['document', 'requestAnimationFrame', 'cancelAnimationFrame'].map(key => [key, Object.getOwnPropertyDescriptor(global, key)]));
  let pending;
  let output;
  const reads = [], writes = [], stamps = [];
  const input = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) input[i * 4 + 3] = i % 256;
  const container = {
    clientWidth: width, clientHeight: height,
    appendChild(child) { child.parentNode = this; },
    removeChild(child) { child.parentNode = null; }
  };
  global.document = { createElement() {
    const context = {
      clearRect() {}, fillRect() {},
      drawImage(stamp, x, y) { stamps.push([x, y, this.globalAlpha]); },
      createRadialGradient() { return { addColorStop() {} }; },
      getImageData(x, y, w, h) {
        reads.push([x, y, w, h]);
        if (w === width && h === height) return { data: input.slice() };
        const data = new Uint8ClampedArray(w * h * 4);
        for (let row = 0; row < h; row++) {
          const start = ((y + row) * width + x) * 4;
          data.set(input.subarray(start, start + w * 4), row * w * 4);
        }
        return { data };
      },
      putImageData(image, x, y) { output = image.data; writes.push([x, y]); }
    };
    return { style: {}, setAttribute() {}, getContext() { return context; } };
  } };
  global.requestAnimationFrame = callback => { pending = callback; return 1; };
  global.cancelAnimationFrame = () => { pending = null; };
  const map = { getContainer: () => container, project: p => p, on() { return this; }, off() { return this; } };
  const layer = heatmap(map, { resolution: 1, data: [{ coordinates: [0, 0] }, { coordinates: [width - 1, height - 1] }], ...paint });
  return {
    layer, reads, writes, stamps,
    draw() {
      layer.redraw();
      const callback = pending;
      pending = null;
      output = undefined;
      callback();
      return output;
    },
    destroy() {
      layer.destroy();
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(global, key, descriptor);
        else delete global[key];
      }
    }
  };
};
