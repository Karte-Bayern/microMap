# microMap release history

## 0.6.0

- Add a native, tree-shakable `/vector-tools` entry for MVT decoding, expressions and basic styles. Check the decoder's dependency footprint against the installed package.
- Supply declarations for every optional module and separate the callable CommonJS bundle from the named ES module exports. Test both import modes after packing.
- Keep camera transitions anchored with `around`. Emit start, change and end events for the axes that moved, including interrupted animations. Keep an unchanged view quiet across the date line.
- Support `promoteId` for GeoJSON and vector sources. Isolate nested query properties and prevent stale source handles, geometry and feature state from leaking into replacement sources.
- Emit render events after painting, report inline edits, cancel superseded style requests and restore readiness when style loading fails. Markers and popups return full coordinates when using the MapLibre API.
- Verify the [compatibility matrix](docs/compatibility.md) against the built ES module in Chromium. Refresh the website's gzip measurements from each build.

## 0.5.0

- Add an opt-in IndexedDB cache for selected public map resources, with freshness and storage limits, cancellation and three retrieval modes.
- Extend the shared tile worker to prepare GeoJSON, including URL parsing, projection, indexing and clustering. Add `setDataAsync` with atomic updates and cancellation of obsolete requests.
- Allow adaptive canvas resolution during sustained expensive camera movement. Expose active pixel ratio and worker status in render diagnostics.
- Minify linked bundles with Terser and preserve source maps through both build steps. Check maps for stale builds as well as JavaScript.

## 0.4.0

- Index large GeoJSON sources and individual cluster levels with a compact spatial index. Keep small and wide queries linear.
- Build the existing standalone vector renderer from separate ES modules in `src/vector/`. Decoder, expressions, layout, drawing, cache, source processing and feature queries can be tested independently.
- Run offline pixel checks and reproducible panning benchmarks in Chromium on CI. The JSON report includes browser, device scale, fixture, median and p95.

## 0.3.1

- Bound vector cache entries independently of bytes. Discard unused synthetic tiles and allow evicted empty tiles to be fetched again. The current view stays protected.
- Query the text and icons that survived collision handling in the last frame. Hit regions use padded placement bounds.
- Track loading per source, pass the previous style to `transformStyle` and enforce minimum pitch throughout the camera lifecycle.
- Retry failed PMTiles directory reads on the next access while preserving shared in-flight requests and archive consistency.
- Compress the standalone vector script with Terser during development builds. The 64 KiB gzip limit and dependency-free runtime remain unchanged.
