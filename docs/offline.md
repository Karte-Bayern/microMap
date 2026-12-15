# Persistent offline cache

`@karte.bayern/micromap/offline` stores public map responses in IndexedDB
when you opt in. Load `lib/microMap.offline.js` for the standalone
`microMapOffline` factory in a classic script. The module requires no map or
service worker. Use it with data you host or have permission to store.

## Cache your own tiles

The following example assumes your application serves both the style and its
resources on the same origin. Give the map a container with a nonzero height.

```js
import { Map } from '@karte.bayern/micromap/bundle';
import offline from '@karte.bayern/micromap/offline';

const cache = offline({
  name: 'city-v1',
  allow: url => url.pathname.startsWith('/maps/') && !url.search,
  maxBytes: 32 * 1024 * 1024,
  maxEntries: 1000,
  maxAge: 12 * 60 * 60 * 1000,
  onError: error => console.warn('Local map storage', error)
});

const map = new Map({
  container: 'map',
  style: '/maps/style.json',
  offline: cache
});
```

Only resources requested through the cache can be replayed. Browsing an
area stores the tiles the map requests. A different zoom or a missing style
may still need the network. The application shell, scripts and fonts need
their own offline delivery strategy. Keep attribution visible offline.

To open a previously visited area without network access, create a new
instance with the same name, selection settings and `mode: 'offline-only'`
before constructing the map. A mode change affects subsequent requests.

| Mode | Behaviour |
| --- | --- |
| `cache-first` (default) | Read a fresh entry, otherwise fetch and store it. |
| `network-first` | Try the network and update the cache. A network failure or HTTP 5xx can fall back to a fresh entry. |
| `offline-only` | Return a fresh entry or reject with `error.code === 'OFFLINE_MISS'`. This includes excluded requests and unavailable storage. |

## Standalone use

```js
const controller = new AbortController();
const style = await (await cache.fetch('/maps/style.json')).json();
const tile = await cache.tile('/maps/0/0/0.png', { signal: controller.signal });
cache.setMode('offline-only');
const cachedTile = await cache.tile('/maps/0/0/0.png');
console.log(style.name, tile.size, cachedTile.size, await cache.stats());
```

`cache.fetch(input, init?)` is a bound Fetch-compatible function. It returns a
`Response`. `cache.tile(input, init?)` returns a `Blob` and rejects unsuccessful
HTTP responses with code `HTTP`. You can supply an alternative network
`fetch` to the factory. It should respect the provided credentials and signal,
and return a standard `Response`.

Concurrent requests for the same selected URL and mode share one operation
per instance. Each consumer receives its own readable body. Aborting one
consumer leaves the others running. Aborting the final consumer cancels
the underlying request.

For an existing `HTMLImageElement`, install its load and error handlers first.
`cache.image(image, url, init?)` assigns a temporary object URL, releases it
after a successful load or error, and returns a cancellation function.
Calling it repeatedly is safe. A cancelled request does not report an
image error. A failed fetch reaches the image's error handler with the
original exception in `event.error`. Allow `blob:` images in the page's
content security policy if you use these image paths.

```js
const cancel = cache.image(document.querySelector('#preview'), '/maps/0/0/0.png');
// When the preview is no longer needed
cancel();
```

The core raster map accepts `microMap(container, { tiles, offline: cache })`.
Its optional preloads use the same persistent cache. For the standalone
canvas raster renderer, pass `microMapRaster(map, { offline: cache })`.
URL templates and URL-returning callbacks use the cache. Callbacks that
return a Blob directly still control their own data access. Removing a
source or destroying a map cancels its pending image requests. The cache
remains open for other maps sharing the same instance.

## Which requests are stored

The default selection covers same-origin HTTP(S) GETs without query strings.
The cache sends these requests with `credentials: 'omit'`. The URL, including
any selected query string and excluding the fragment, identifies a response.

- Set `origins` to an array of exact origins to replace the default. Include
  `location.origin` if you also want local resources. Cross-origin servers
  must allow reading the response through CORS.
- Supply `allow(url, request)` to narrow the selection. With a filter, query
  strings are eligible only when it explicitly returns `true`. Restrict it
  to public paths and known parameters. Never select signed URLs or tokens.
- Explicit credentials other than `omit`, URL credentials, custom headers
  (including authorization and range requests), non-default HTTP cache modes,
  integrity checks and no-CORS requests bypass storage. A `Request` object
  normally carries `credentials: 'same-origin'`, so construct public requests
  with `credentials: 'omit'`.
- In either online mode, excluded requests pass through to the configured
  network function. Selection controls persistence. To forbid network access
  through the cache, use `offline-only`.
- Only readable, unredirected HTTP 200 responses are stored. Private,
  no-store, no-cache, partial and variant responses are excluded, except
  for `Vary: Accept-Encoding`. A shorter server lifetime takes precedence.
  Replayed responses retain their binary data and selected content and
  caching headers. They are reconstructed locally and have no response URL.

## Limits, status and cleanup

Defaults are 64 MiB of response bodies (`maxBytes`), 2,000 entries
(`maxEntries`) and 24 hours (`maxAge` in milliseconds). Each option takes a
positive integer. Expired entries are removed on lookup, writes or a status
check. When a limit is exceeded, the least recently used entries are evicted
first. Oversize downloads remain usable online. Browser storage includes
additional metadata and may also be cleared or limited by the browser.

`await cache.stats()` returns the current `mode`, `available`, `entries`,
`bytes` and `lastError`. Instance counters include `hits`, `misses`, `writes`,
`evictions`, `expired`, `errors`, `bypassed` and `network`. Unavailable
IndexedDB or a quota failure is reported through `onError` and status.
Online responses remain usable. A failed write rolls back its transaction.

```js
await cache.delete('/maps/0/0/0.png'); // true if present
await cache.clear();                   // clear this named cache
await cache.close();                   // release the connection
```

Closing preserves stored responses. To remove them permanently, call
`clear()` first. Stop other writers using the same name before clearing.
Use separate names for different datasets or versions and remove old caches
when they are no longer needed.

The local [browser checks](../test/offline-browser.html) exercise persistence,
eviction, expiry, concurrent requests, cancellation and simulated storage
failures with synthetic responses. Add `?min=1` to check the minified script.
