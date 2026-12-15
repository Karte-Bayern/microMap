import { root, clamp, finite } from './util.mjs';

// Reduce fill rate only after sustained expensive camera motion. A quiet
// period always restores the requested resolution, even after the last pan.
export function adaptiveQuality(setting, redraw) {
  const target = clamp(finite(setting.targetFrameMs, 16), 1, 100);
  let samples = 0, cap = Infinity, moving = false, timer;
  function reset() {
    samples = 0;
    moving = false;
    if (isFinite(cap)) {
      cap = Infinity;
      redraw();
    }
  }
  return {
    move() {
      moving = true;
      root.clearTimeout(timer);
      timer = root.setTimeout(reset, 220);
    },
    frame(ms, ratio) {
      if (!moving) return;
      moving = false;
      samples = ms > target ? samples + 1 : 0;
      if (samples >= 3 && ratio > 1) {
        cap = Math.max(1, ratio - 0.5);
        samples = 0;
        redraw();
      }
    },
    ratio(requested) { return Math.min(cap, requested); },
    destroy() { root.clearTimeout(timer); }
  };
}
