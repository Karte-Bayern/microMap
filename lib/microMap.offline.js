/*! microMap.offline.js v0.6.0 | MIT */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else {
    root.microMapOffline = factory(root);
    if (typeof root.microMap === 'function') root.microMap.offline = root.microMapOffline;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var imageJobs = new WeakMap();

  function failure(code, message) {
    var error = new Error('microMap.offline: ' + message);
    error.code = code;
    return error;
  }
  function limit(value, fallback) {
    if (value == null) return fallback;
    if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError('microMap.offline: expected a positive integer');
    return value;
  }
  function checkAbort(signal) {
    if (signal && signal.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
  }
  function address(input) {
    var url = new URL(input && input.url || input, root.location && root.location.href);
    url.hash = '';
    return url;
  }

  // Metadata is separate from the binary payload. Updating LRU order, pruning
  // expired responses and checking totals never re-serialize cached bodies.
  function openDatabase(name) {
    return new Promise(function (resolve, reject) {
      if (!root.indexedDB) throw failure('UNAVAILABLE', 'IndexedDB is unavailable');
      var opening = root.indexedDB.open('microMap.offline:' + name, 1);
      var blocked = false;
      opening.onblocked = function () {
        blocked = true;
        reject(failure('BLOCKED', 'database upgrade is blocked'));
      };
      opening.onupgradeneeded = function () {
        var db = opening.result;
        db.createObjectStore('totals');
        db.createObjectStore('bodies');
        var records = db.createObjectStore('records');
        records.createIndex('used', 'used');
        records.createIndex('expires', 'expires');
      };
      opening.onerror = function () { reject(opening.error); };
      opening.onsuccess = function () {
        if (blocked) opening.result.close();
        else resolve(opening.result);
      };
    });
  }

  // One transaction owns each read/touch or replacement/eviction, even with
  // several open tabs. A quota error rolls back both records and accounting.
  function transaction(db, action, key, payload, limits, signal) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(['totals', 'records', 'bodies'], 'readwrite');
      var totals = tx.objectStore('totals');
      var records = tx.objectStore('records');
      var bodies = tx.objectStore('bodies');
      var result = { evictions: 0, expired: 0 };
      var state, error, now;
      function abort() { try { tx.abort(); } catch (_) {} }
      if (signal) signal.addEventListener('abort', abort, { once: true });
      function finish() { if (signal) signal.removeEventListener('abort', abort); }
      tx.onabort = function () { finish(); reject(error || tx.error || failure('ABORT', 'transaction aborted')); };
      tx.oncomplete = function () { finish(); resolve(result); };
      function read(request, next) {
        request.onsuccess = function () {
          try { next(request.result); } catch (reason) { error = reason; abort(); }
        };
      }
      function remove(id, record) {
        records.delete(id);
        bodies.delete(id);
        state.bytes -= record.size;
        state.entries--;
      }
      function save() {
        result.bytes = state.bytes;
        result.entries = state.entries;
        totals.put(state, 0);
      }
      function full() { return state.entries > limits.maxEntries || state.bytes > limits.maxBytes; }
      function trim() {
        if (!full()) return save();
        read(records.index('used').openCursor(), function (cursor) {
          if (!cursor || !full()) return save();
          remove(cursor.primaryKey, cursor.value);
          result.evictions++;
          cursor.continue();
        });
      }
      function update(previous) {
        if (previous && action === 'read' && previous.expires > now && previous.saved + limits.maxAge > now) {
          previous.used = ++state.clock;
          records.put(previous, key);
          read(bodies.get(key), function (body) { result.body = body; });
        } else if (previous) {
          remove(key, previous);
          result.deleted = true;
          if (action === 'read') result.expired++;
        }
        if (action === 'write') {
          var size = payload.data.byteLength;
          state.bytes += size;
          state.entries++;
          records.put({ size: size, saved: payload.saved, expires: payload.saved + payload.age, used: ++state.clock }, key);
          bodies.put({ data: payload.data, headers: payload.headers }, key);
        }
        trim();
      }
      read(totals.get(0), function (current) {
        state = current || { clock: 0, bytes: 0, entries: 0 };
        now = Date.now();
        if (action === 'clear') {
          records.clear();
          bodies.clear();
          totals.clear();
          return;
        }
        if (action === 'read' || action === 'delete') return read(records.get(key), update);
        read(records.index('expires').openCursor(), function (cursor) {
          if (cursor && cursor.value.expires <= now) {
            remove(cursor.primaryKey, cursor.value);
            result.expired++;
            cursor.continue();
          } else if (action === 'write') read(records.get(key), update);
          else trim();
        });
      });
    });
  }

  function lifetime(response, limits) {
    if (response.status !== 200 || response.redirected || !response.headers || response.type === 'opaque') return 0;
    var headers = response.headers;
    var control = headers.get('cache-control') || '';
    if (/\b(no-store|no-cache|private)\b/i.test(control) || headers.has('set-cookie') || headers.has('content-range') ||
        headers.has('vary') && !/^accept-encoding$/i.test(headers.get('vary'))) return 0;
    if (+headers.get('content-length') > limits.maxBytes) return 0;
    var age = limits.maxAge;
    var max = /(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(control);
    if (max) {
      var serverDate = Date.parse(headers.get('date'));
      var elapsed = Math.max(0, (+headers.get('age') || 0) * 1000, serverDate ? Date.now() - serverDate : 0);
      age = Math.min(age, +max[1] * 1000 - elapsed);
    }
    else if (headers.has('expires')) age = Math.min(age, Date.parse(headers.get('expires')) - Date.now());
    return age > 0 ? age : 0;
  }

  return function microMapOffline(options) {
    options = options || {};
    var name = options.name == null ? 'default' : options.name;
    if (!name || typeof name !== 'string') throw new TypeError('microMap.offline: expected a cache name');
    var limits = {
      maxEntries: limit(options.maxEntries, 2000),
      maxBytes: limit(options.maxBytes, 64 * 1024 * 1024),
      maxAge: limit(options.maxAge, 86400000)
    };
    var origins = options.origins == null ? (root.location && /^https?:/.test(root.location.origin) ? [root.location.origin] : []) : options.origins;
    if (!Array.isArray(origins) || origins.some(function (value) { return new URL(value).origin !== value; })) {
      throw new TypeError('microMap.offline: expected exact origins');
    }
    origins = origins.slice();
    var network = options.fetch || (root.fetch && root.fetch.bind(root));
    var counts = { hits: 0, misses: 0, writes: 0, evictions: 0, expired: 0, errors: 0, network: 0, bypassed: 0 };
    var pending = new Map();
    var opening, lastError, mode;
    var closed = false;
    function invalidate(key) {
      pending.forEach(function (job, id) {
        if (key == null || job.key === key) {
          job.invalidated = true;
          pending.delete(id);
        }
      });
    }
    function setMode(next) {
      if (next !== 'cache-first' && next !== 'network-first' && next !== 'offline-only') {
        throw new TypeError('microMap.offline: unknown mode');
      }
      mode = next;
      return api;
    }
    function report(error) {
      counts.errors++;
      lastError = error;
      if (options.onError) {
        try { options.onError(error); } catch (_) {}
      }
    }
    function assertOpen() {
      if (closed) throw failure('CLOSED', 'cache is closed');
    }
    async function store(action, key, payload, signal) {
      assertOpen();
      checkAbort(signal);
      if (!opening) {
        opening = openDatabase(name).then(function (db) {
          db.onversionchange = function () { db.close(); opening = null; };
          return db;
        }, function (error) { report(error); return null; });
      }
      var db = await opening;
      assertOpen();
      checkAbort(signal);
      if (!db) return null;
      try {
        var result = await transaction(db, action, key, payload, limits, signal);
        counts.expired += result.expired;
        counts.evictions += result.evictions;
        return result;
      } catch (error) {
        checkAbort(signal);
        report(error);
        return null;
      }
    }
    // A public URL is the whole cache key. Avoid sharing responses across
    // credentials, headers, byte ranges or application-specific requests.
    function eligible(url, input, init) {
      if (!/^https?:$/.test(url.protocol) || origins.indexOf(url.origin) < 0 || url.username || url.password) return false;
      if (String(init.method || input.method || 'GET').toUpperCase() !== 'GET' || init.body != null) return false;
      var credentials = init.credentials || input.credentials;
      if (credentials && credentials !== 'omit') return false;
      var policy = init.cache || input.cache;
      if (policy && policy !== 'default') return false;
      if (init.integrity || input.integrity || init.mode === 'no-cors' || input.mode === 'no-cors') return false;
      var headers = new Headers(init.headers || input.headers);
      if (!headers.keys().next().done) return false;
      if (!options.allow) return !url.search;
      return options.allow(new URL(url.href), new Request(url.href, { credentials: 'omit', signal: init.signal || input.signal })) === true;
    }
    async function cached(key, signal) {
      var result = await store('read', key, null, signal);
      checkAbort(signal);
      if (result && result.body) {
        counts.hits++;
        return new Response(result.body.data, { headers: result.body.headers });
      }
      counts.misses++;
    }
    async function request(input, init, signal) {
      checkAbort(signal);
      if (!network) throw failure('NO_FETCH', 'fetch is unavailable');
      counts.network++;
      return network(input, init);
    }
    async function load(job, init, strategy) {
      var key = job.key;
      var signal = job.controller.signal;
      var response;
      if (strategy !== 'network-first') {
        response = await cached(key, signal);
        if (response) return response;
        if (strategy === 'offline-only') throw failure('OFFLINE_MISS', 'no eligible fresh response');
      }
      try {
        response = await request(key, init, signal);
      } catch (error) {
        checkAbort(signal);
        if (strategy === 'network-first' && error && error.name !== 'AbortError') {
          var fallback = await cached(key, signal);
          if (fallback) return fallback;
        }
        throw error;
      }
      checkAbort(signal);
      if (response.status >= 500) {
        if (strategy === 'network-first') return await cached(key, signal) || response;
        return response;
      }
      var saved = Date.now();
      var age = lifetime(response, limits);
      if (age && !job.invalidated) {
        try {
          var data = await response.clone().arrayBuffer();
          checkAbort(signal);
          if (data.byteLength <= limits.maxBytes && !job.invalidated && saved + age > Date.now()) {
            var headers = {};
            ['content-type', 'content-language', 'cache-control', 'expires', 'etag', 'last-modified'].forEach(function (header) {
              if (response.headers.has(header)) headers[header] = response.headers.get(header);
            });
            if (await store('write', key, { data: data, headers: headers, saved: saved, age: age }, signal)) counts.writes++;
            return response;
          }
        } catch (error) {
          checkAbort(signal);
          report(error);
        }
      }
      if (strategy === 'network-first' && !job.invalidated) await store('delete', key, null, signal);
      return response;
    }

    // Coalesce identical requests. A caller can cancel independently, and
    // the underlying fetch is aborted once its final consumer goes away.
    async function fetchCached(input, init) {
      assertOpen();
      init = init || {};
      var signal = init.signal || input.signal;
      checkAbort(signal);
      var url = address(input);
      if (!eligible(url, input, init)) {
        counts.bypassed++;
        if (mode === 'offline-only') throw failure('OFFLINE_MISS', 'request excluded from cache');
        return request(input, init, signal);
      }
      var id = mode + ':' + url.href;
      var job = pending.get(id);
      if (!job) {
        job = { key: url.href, controller: new AbortController(), users: 0 };
        pending.set(id, job);
        // Snapshot options before an asynchronous lookup. Do not retain a
        // mutable Headers object that could acquire credentials afterwards.
        var anonymous = Object.assign({}, init, { headers: {}, credentials: 'omit', signal: job.controller.signal });
        job.promise = load(job, anonymous, mode);
      }
      job.users++;
      return new Promise(function (resolve, reject) {
        var done = false;
        function settle(error, response) {
          if (done) return;
          done = true;
          if (signal) signal.removeEventListener('abort', cancel);
          job.controller.signal.removeEventListener('abort', cancel);
          if (!--job.users) {
            if (pending.get(id) === job) pending.delete(id);
            if (!response) job.controller.abort();
          }
          if (error) reject(error);
          else {
            try { resolve(job.users ? response.clone() : response); } catch (reason) { reject(reason); }
          }
        }
        function cancel(event) { settle(event.target.reason || new DOMException('Aborted', 'AbortError')); }
        if (signal) signal.addEventListener('abort', cancel, { once: true });
        job.controller.signal.addEventListener('abort', cancel, { once: true });
        job.promise.then(function (response) { settle(null, response); }, function (error) { settle(error); });
      });
    }
    // Keep ownership of the object URL until the browser has finished
    // decoding it. Reusing an element also cancels its previous request.
    function image(target, url, init) {
      var previous = imageJobs.get(target);
      if (previous) previous();
      var signal = init && init.signal;
      var controller = new AbortController();
      var objectURL;
      var active = true;
      function release() {
        if (!active) return;
        active = false;
        imageJobs.delete(target);
        if (signal) signal.removeEventListener('abort', cancel);
        target.removeEventListener('load', release, true);
        target.removeEventListener('error', release, true);
        if (objectURL) root.URL.revokeObjectURL(objectURL);
      }
      function cancel() {
        if (!active) return;
        release();
        controller.abort();
        if (objectURL && target.src === objectURL) target.removeAttribute('src');
      }
      imageJobs.set(target, cancel);
      if (signal && signal.aborted) {
        cancel();
        return cancel;
      }
      if (signal) signal.addEventListener('abort', cancel, { once: true });
      api.tile(url, Object.assign({}, init, { signal: controller.signal })).then(function (blob) {
        if (!active) return;
        objectURL = root.URL.createObjectURL(blob);
        target.addEventListener('load', release, true);
        target.addEventListener('error', release, true);
        target.src = objectURL;
      }).catch(function (error) {
        if (!active) return;
        release();
        if (target.dispatchEvent && root.ErrorEvent) {
          target.dispatchEvent(new root.ErrorEvent('error', { message: error.message, error: error }));
        } else if (target.onerror) target.onerror(error);
      });
      return cancel;
    }

    var api = {
      fetch: fetchCached,
      image: image,
      tile: async function (url, init) {
        var response = await fetchCached(url, init);
        if (!response.ok) throw failure('HTTP', 'tile returned HTTP ' + response.status);
        return response.blob();
      },
      setMode: setMode,
      stats: async function () {
        var result = await store('stats');
        return Object.assign({}, counts, { mode: mode, available: !!result, entries: result ? result.entries : 0,
          bytes: result ? result.bytes : 0, lastError: lastError || null });
      },
      delete: async function (url) {
        var key = address(url).href;
        invalidate(key);
        var result = await store('delete', key);
        return !!(result && result.deleted);
      },
      clear: async function () {
        invalidate();
        return !!(await store('clear'));
      },
      close: async function () {
        closed = true;
        pending.forEach(function (job) { job.controller.abort(); });
        var db = await opening;
        if (db) db.close();
      }
    };
    return setMode(options.mode == null ? 'cache-first' : options.mode);
  };
});
