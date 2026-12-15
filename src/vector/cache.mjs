function tileCache(maxCacheTiles, maxCacheBytes) {
  var cache = Object.create(null), cacheBytes = 0, cacheCount = 0;
  var errors = new Map(), entrySerial = 0;
  function clear() {
    for (var key in cache) delete cache[key];
    errors.clear();
    cacheBytes = cacheCount = 0;
  }

  function removeCache(key) {
    var entry = cache[key];
    if (!entry) return;
    cacheBytes -= entry.bytes;
    cacheCount--;
    delete cache[key];
  }

  function storeTile(tile, key, sourceId, data, bytes, used) {
    var count = Math.pow(2, tile.z);
    removeCache(key);
    cacheCount++;
    cacheBytes += bytes;
    errors.delete(key);
    return cache[key] = { key: key, sourceId: sourceId, z: tile.z, x: ((tile.x % count) + count) % count,
      y: tile.y, data: data || { layers: [] }, bytes: bytes, used: used, serial: ++entrySerial };
  }

  function trimCache(needed) {
    // Protect the visible working set, including permanent errors. Otherwise
    // a small limit could cause the same requests to loop on every redraw.
    if (errors.size > maxCacheTiles) errors.forEach(function (_, key) {
      if (errors.size > maxCacheTiles && !needed[key]) errors.delete(key);
    });
    if (cacheBytes <= maxCacheBytes && cacheCount <= maxCacheTiles) return;
    var candidates = [];
    var key;
    for (key in cache) if (!needed[key]) candidates.push(cache[key]);
    candidates.sort(function (a, b) { return a.used - b.used; });
    for (var i = 0; i < candidates.length && (cacheBytes > maxCacheBytes || cacheCount > maxCacheTiles); i++) removeCache(candidates[i].key);
  }
  return { cache, errors, removeCache, storeTile, trimCache, clear,
    get count() { return cacheCount; }, get bytes() { return cacheBytes; } };
}

export { tileCache };
