// Sort-tile-recursive packing. Each feature occupies exactly one slot,
// including lines and polygons that cross many tile boundaries. Blocks are
// contiguous typed arrays so a worker can transfer them without rebuilding.
const block = 32;

export function buildIndex(items) {
  if (items.length < 512) return null;
  const order = new Uint32Array(items.length);
  for (let i = 0; i < items.length; i++) order[i] = i;
  // Sort on contiguous keys. Reading items[i].bbox through object graphs
  // on every comparison is expensive on large collections.
  const key = new Float64Array(order.length);
  const compare = (a, b) => key[a] - key[b];
  const n = Math.ceil(items.length / block);
  const strip = block * Math.ceil(Math.sqrt(n));
  for (let i = 0; i < order.length; i++) key[i] = items[i].bbox[0];
  order.sort(compare);
  for (let i = 0; i < order.length; i++) key[i] = items[i].bbox[1];
  for (let i = 0; i < order.length; i += strip) order.subarray(i, i + strip).sort(compare);
  const bounds = new Float64Array(4 * n);
  for (let i = 0; i < n; i++) {
    let x = Infinity, y = Infinity, u = -Infinity, v = -Infinity;
    for (let j = i * block; j < (i + 1) * block && j < order.length; j++) {
      const box = items[order[j]].bbox;
      x = Math.min(x, box[0]);
      y = Math.min(y, box[1]);
      u = Math.max(u, box[2]);
      v = Math.max(v, box[3]);
    }
    bounds.set([x, y, u, v], i * 4);
  }
  return { order, bounds };
}

// A null result requests the regular linear scan for small collections and
// wide queries. Sorting the shortlist restores the original paint order.
export function candidates(index, x, y, u, v) {
  if (!index) return null;
  const { order, bounds } = index;
  const ids = [];
  for (let i = 0; i < bounds.length; i += 4) {
    if (bounds[i] > u || bounds[i + 1] > v || bounds[i + 2] < x || bounds[i + 3] < y) continue;
    if (ids.length >= order.length / 4) return null;
    const start = i / 4 * block;
    for (let j = start; j < start + block && j < order.length; j++) ids.push(order[j]);
  }
  return ids.sort((a, b) => a - b);
}
