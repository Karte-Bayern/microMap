# MapLibre API compatibility matrix

This matrix describes the microMap ES module exported by
`@karte.bayern/micromap/bundle`. The [migration guide](maplibre.md) covers
imports and the style language. The checks exercise microMap against local
fixtures. They do not compare screenshots or event traces with a particular
MapLibre release.

Run `npm run check` and then `npm run check:browser` in a checkout with the
[browser dependencies](benchmarks.md) installed. The check names below
match the output of `test/compatibility-browser.html`, which imports the built
`dist/micromap.mjs`. The runner checks the table against the executed cases
and records each outcome in `browser-results/report.json`. The other test
files are relative to `test/`.

## Tested application behaviour

| Area | Behaviour covered | Browser check |
| --- | --- | --- |
| Construction | A Style v8 object supplies the initial center and zoom. `project` accepts a coordinate object and `unproject` returns a `LngLat`. | Lifecycle |
| Loading | `style.load`, `load` and `idle` arrive in order. `once('idle')` returns a Promise. Wait for `idle` for a settled initial view. | Lifecycle |
| Camera | `jumpTo` brackets changes to the center, zoom, pitch and bearing with start and end events. `resetNorthPitch` respects `minPitch`. | Camera events |
| Anchored zoom | `easeTo({ around, zoom, duration: 0 })` keeps a visible location at the same screen position. Camera bounds can constrain that position. | Zoom anchor |
| GeoJSON by URL | `getSource(id).setData(url)` marks the source pending. `isSourceLoaded` tracks other sources separately and returns false for a missing ID. | Source loading |
| Inline updates | Replacing GeoJSON and editing a paint property produce source, style and render notifications. The next idle frame exposes the updated ID. | Edit events |
| Feature identity | A GeoJSON source's string `promoteId` selects a property as the ID for source queries, rendered queries and feature state. | Promoted IDs |
| Paint and filtering | Setting and clearing a feature-state key changes circle pixels. Query hits contain independent state snapshots. A layer filter leaves source data intact. | Paint and queries |
| Symbols | A box can hit the edge of a visible label at 0° and 45° pitch. A colliding label becomes selectable when the winning layer is hidden. | Symbol placement |
| Pointer events | A layer-scoped `mousemove` handler receives the matching feature, map and point. `off` removes it. | Layer events |
| Style replacement | `transformStyle(previous, next)` receives the last applied style including edits. A superseded response cannot replace the newer style. | Style replacement |
| Unsupported options | Image, video and canvas layers are skipped. The projection stays Mercator, terrain stays flat and the RTL plugin stays unavailable. | Fallbacks |
| UI | A custom control, marker and popup mount together. Repeated `remove()` detaches the UI and calls the control's cleanup once. | UI and teardown |

## Limits and differences

| Area | Behaviour to plan for | Evidence |
| --- | --- | --- |
| Source queries | GeoJSON queries cover source data or its current cluster level. Vector queries use loaded tiles and can return several fragments of one feature. Heatmaps have no individual rendered hits. | `query-clusters.test.js`, `maplibre.test.js`, `style.test.js` |
| Text and picking | The browser supplies fonts. Padded placement bounds determine symbol hits, including transparent space within a label. | Symbol placement and the optional-icon cases in `style.test.js` |
| Canvas | In perspective, ground tiles, buildings and labels can occupy different surfaces. Use the export module to capture the complete map. | `consumer-browser.html`, `terrain-browser.html` |
| Image, video and canvas sources | Style layers backed by these sources are skipped. The vector renderer lists skipped layer IDs in `getStyleReport().skippedLayers`. | Fallbacks and the lifecycle case in `maplibre.test.js` |
| Elevation and projection | Hillshade and colour relief use DEM data on a plane. `setTerrain` leaves `getTerrain()` at `null`. Globe requests leave the projection at Mercator. `setLight` warns and leaves lighting unchanged. | Fallbacks, `terrain-browser.html` |
| Worker and text plugin settings | `setWorkerUrl` changes the default URL for subsequent maps. A map's `workerUrl` takes precedence. `setRTLTextPlugin` does not load a plugin. | Fallbacks, `worker.test.js`, `worker-browser.html` |
| Camera options | Use `fitBounds` or `cameraForBounds` for padding. The camera adapter rejects nonzero `offset` and `padding` in direct camera transitions. | `camera-compose.test.js` |
| Marker coordinates | With the MapLibre facade loaded, positioned markers and popups return a `LngLat` including `wrap()` and `distanceTo()`. Standalone UI coordinates provide `lng`, `lat` and `toArray()`. | UI and teardown, `ui.test.js` |

## Additional regression coverage

- `maplibre.test.js` exercises relative style URLs, TileJSON, multiple sources,
  custom protocols, request transformation and pixel-ratio caps.
- `tile-scheme.test.js` checks TMS and XYZ row selection, including explicit
  source overrides and the `{-y}` placeholder.
- `source-loading.test.js` covers pending and failed source documents,
  replacement, discarded GeoJSON carrier tiles and bounded empty tile caches.
- `pmtiles.test.js` checks recovery from failed archive directory reads and
  protects a replacement entry against an older request finishing late.
