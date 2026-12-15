# Migrating from MapLibre GL JS

The [compatibility matrix](compatibility.md) links supported behaviour to
automated browser checks and lists the remaining differences.

microMap implements the parts of MapLibre GL JS that most applications use,
with the same names, arguments and events. In many applications migrating is
a change of import:

```diff
-import maplibregl from 'maplibre-gl';
-import 'maplibre-gl/dist/maplibre-gl.css';
+import * as maplibregl from '@karte.bayern/micromap/bundle';
```

or, without a bundler:

```diff
-<script src="https://unpkg.com/maplibre-gl/dist/maplibre-gl.js"></script>
-<link href="https://unpkg.com/maplibre-gl/dist/maplibre-gl.css" rel="stylesheet">
+<script src="https://unpkg.com/@karte.bayern/micromap/dist/micromap.min.js"></script>
+<script>const maplibregl = microMap.maplibre;</script>
```

No stylesheet is needed; controls, markers and popups inject their own small
CSS with `micromap-` class names.

## What behaves the same

- **Map options**: `container`, `style` (URL or object), `center`, `zoom`,
  `bearing`, `pitch`, `minZoom`, `maxZoom`, `minPitch`, `maxPitch` (≤ 85),
  `maxBounds`, `bounds` + `fitBoundsOptions`, `interactive` and the individual
  handler switches, `attributionControl`, `hash`, `transformRequest`.
  Zoom levels use MapLibre's 512 px tiles.
- **Style loading**: style JSON by URL (relative URLs resolve against it),
  TileJSON for vector, raster and raster-dem sources, several vector sources,
  GeoJSON inline or by URL (including clustering), raster/XYZ and WMS-style
  raster sources, sprites (`@2x` on dense screens), the style's default camera,
  `sky`.
  Vector, raster and raster-dem sources accept `scheme: 'tms'` directly or
  through TileJSON; an explicit source scheme overrides the metadata.
- **Style editing**: `addSource`, `getSource().setData()`, `removeSource`,
  `addLayer(layer, beforeId)`, `moveLayer`, `removeLayer`, `setPaintProperty`,
  `setLayoutProperty`, `setFilter`, `setLayerZoomRange`, `getStyle`,
  `setStyle`, `getLayersOrder`, `addImage`/`updateImage`/`removeImage`/`loadImage`.
- **Data**: `queryRenderedFeatures()` with a point, a box of two corners or the
  whole view, and `{ layers, filter }`,
  `querySourceFeatures(source, { sourceLayer, filter })`, `setFeatureState`,
  `getFeatureState`, `removeFeatureState`, `['feature-state', …]` in paint.
- **Camera**: `jumpTo`, `easeTo`, `flyTo`, `panTo`, `panBy`, `zoomTo`,
  `zoomIn`, `zoomOut`, `rotateTo`, `resetNorth`, `resetNorthPitch`,
  `snapToNorth`, `fitBounds`, `cameraForBounds`, `stop`, `project`,
  `unproject`, `getBounds`, zoom and pitch limit setters. Animations respect
  `prefers-reduced-motion` unless `essential`.
- **Events**: `load`, `idle`, `style.load`, `styledata`, `sourcedata`, `data`,
  `error`, `remove`, `render`, camera events (`move`, `zoom`, `rotate`,
  `pitch` with `*start`/`*end`), pointer events and layer-scoped
  `map.on('click', layerId, …)`, `mouseenter`/`mouseleave`; `once(type)`
  without a handler returns a Promise.
- **UI**: `Marker` (draggable, popups, rotation), `Popup`,
  `NavigationControl`, `ScaleControl`, `GeolocateControl`,
  `AttributionControl`, `FullscreenControl`, custom `IControl`s.
- **Globals**: `addProtocol`/`removeProtocol` (e.g. for PMTiles loaders),
  `LngLat`, `LngLatBounds`, `getVersion`, `setWorkerUrl`, `getWorkerUrl`.
  `setRTLTextPlugin` is accepted but does not load a plugin.

## Camera and feature identity

`jumpTo`, `easeTo` and `flyTo` accept an `around` coordinate that stays at
its screen position while the camera changes. It takes precedence over
`center`. Bounds can constrain the result. Motion state is visible through
`isMoving()`, `isZooming()`, `isRotating()` and `isPitching()`.

Set `promoteId: 'code'` on a GeoJSON or vector source to identify features
by a property. A vector source can also use a layer mapping such as
`promoteId: { roads: 'road_id' }`. Missing properties preserve the original
ID. The chosen IDs apply to queries, filters and feature state. GeoJSON
snapshots returned by `getData()` retain the input IDs.

## Rendering under load

The following microMap options can be used independently.

- Pass an [offline cache](offline.md) as `offline` to store selected public
  requests in IndexedDB. Configure a custom network fetcher on the cache.
  Custom protocol handlers remain responsible for their own network access.
- Set `adaptiveQuality: true` to reduce the canvas pixel ratio by 0.5 after
  three consecutive moving frames over 16 ms. The minimum ratio is 1.
  The renderer restores the requested resolution after 220 ms without
  movement. Use `{ targetFrameMs: 24 }` to adjust the threshold (1–100 ms).
  This is off by default. Picking and layout use CSS pixels throughout.
- A classic standalone script can start a shared worker from its own URL.
  When using ES modules or a bundler, serve the matching standalone
  `microMap.vector.min.js` on your origin and pass its URL as `workerUrl`.
  `setWorkerUrl(url)` sets the default for subsequently created maps.
  `worker: false` disables the worker. If startup fails, the main thread
  takes over. Check `map.getRenderStats()` for `worker`, `renderMs` and
  `pixelRatio`.

The worker decodes MVT and prepares GeoJSON from URLs, including JSON
parsing, projection, indexing and clustering. Inline style data and
`source.setData(object)` remain synchronous. For a large replacement,
use `await source.setDataAsync(objectOrUrl)`. The previous snapshot
remains visible until processing succeeds. The promise resolves to
`true` for a published update or `false` if a newer request, a source
removal or map destruction superseded the update. A load or validation
error rejects the promise. Object inputs require a copy on the main thread.

## Style specification

| Area | Support |
| --- | --- |
| Layer types | `background`, `fill`, `line`, `circle`, `symbol`, `fill-extrusion`, `raster`, `hillshade` and `color-relief` (`raster-dem`, Mapbox/Terrarium/custom encodings), `heatmap` |
| Not rendered (reported in `getStyleReport().skippedLayers`) | `image`/`video`/`canvas` sources |
| Expressions | data, zoom and feature-state expressions: `get`, `has`, `id`, `geometry-type`, `properties`, `let`/`var`, `case`, `match`, `coalesce`, `step`, `interpolate` (linear, exponential; `-hcl`/`-lab` interpolate in RGB), comparisons, `all`/`any`/`!`/`in`, type assertions and conversions, `to-rgba`, `rgb`/`rgba`, `heatmap-density`, `elevation`, string, array (`at`, `slice`, `index-of`) and math operators, `format` (text only), `number-format`, legacy filters and functions |
| Approximated | per-section `format` fonts and colours, `text-letter-spacing`, `text-halo-blur`, `symbol-spacing`, pitch/rotation alignment, variable anchors, sort keys, `icon-text-fit`, raster colour adjustments, hillshade methods other than `standard` |
| Text | browser fonts chosen from `text-font`; `glyphs` are not downloaded. Line labels follow their line's curves glyph by glyph (respecting `text-max-angle`); scripts that need shaping (Arabic, Hebrew, Indic, Thai) stay straight |
| Terrain, globe, light | `setTerrain`, `setProjection({ type: 'globe' })` and `setLight` are accepted and ignored with a console warning |

`map._vector.getStyleReport()` lists every skipped layer and every ignored or
approximated property of the loaded style, so differences are never silent.
See [elevation and heatmap examples](modules.md#elevation-and-heatmap-style-layers)
for DEM encodings, colour ramps and point density layers. Heatmap layers do not
participate in `queryRenderedFeatures()`.

## Rendering differences

- Map tiles are painted with Canvas 2D (one canvas per visible tile, reused
  across pans and rotations) and composited by the browser's GPU compositor.
  A tilted view uses coarser tiles towards the horizon; text and icons are
  drawn on a screen-aligned canvas above.
- Buildings (`fill-extrusion`) are drawn with WebGL when available, otherwise
  with Canvas 2D. Translucent buildings are composed opaque first, as in
  MapLibre.
- Far ground in steep views fades into fog; above the far row the sky is
  drawn from the style's `sky` (or defaults). `map.setSky(false)` disables it.
- In tilted views labels scale with distance like MapLibre's viewport-aligned
  symbols (half of the ground's scale change); very distant labels are left out.
- `getCanvas()` returns the label canvas, not a single WebGL canvas. Use the
  `export` module for image export.

## Coexisting with microMap's own APIs

`map.getMap()` returns the underlying core (`microMap(…)` instance) for
features beyond MapLibre's API: raster `preload`, navigation-aware preloading,
context menus, `addRoute`, the perspective camera via `getCamera()`, and the
specialised modules (heatmap, measure, field annotations, routing networks,
scenarios). The core and modules use plain `[longitude, latitude]` arrays.
