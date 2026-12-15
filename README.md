# microMap.js

The open-source map engine of [Karte.Bayern](https://karte.bayern/), a
privately and independently run project from Bavaria for maps, place search,
navigation and regional information. microMap keeps the map layer small and
inspectable, so data, renderer and tile source stay under your control.

A lightweight, dependency-free JavaScript map library with a **MapLibre-shaped
API for a documented subset of MapLibre GL JS**. It renders MapLibre style
documents (vector, GeoJSON and raster sources, sprites, expressions) with a
real perspective camera, 3D buildings, markers, popups and controls — in about
125 KB (min+gzip) for the general-purpose bundle, or from 16 KB for a raster-only map. MIT
licensed.

```js
import { Map, Marker, Popup, NavigationControl } from '@karte.bayern/micromap/bundle';

const map = new Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [11.576, 48.137],
  zoom: 14,
  pitch: 60
});
map.addControl(new NavigationControl());
map.on('load', () => {
  new Marker().setLngLat([11.5755, 48.1374])
    .setPopup(new Popup().setText('Marienplatz'))
    .addTo(map);
});
```

## Why microMap

- **Familiar MapLibre-shaped API.** `Map`, `Marker`, `Popup`, controls,
  `addSource`/`addLayer`, paint/layout/filter setters, feature state,
  `queryRenderedFeatures`, `querySourceFeatures`, `flyTo`/`easeTo`/`fitBounds`,
  `addProtocol`, `transformRequest` and MapLibre-style events are available.
  The [migration guide](docs/maplibre.md) lists the supported subset and the
  rendering differences.
- **Real perspective.** Pitch up to 85° with a horizon, sky and fog; tiles of
  several zoom levels by distance; buildings drawn in 3D with WebGL and a
  depth buffer (Canvas 2D fallback). Raster, vector, GeoJSON, markers and hit
  testing share one camera.
- **Small and modular.** Import only what you use: the raster core is 16 KB,
  the style renderer 65 KB, UI 14 KB. No runtime dependencies, no build step
  required, plain `<script>` tags work.
- **Works without a GPU.** Map tiles are painted with Canvas 2D and composited
  by the browser; WebGL is only an accelerator for 3D buildings.
- **Offline maps.** The optional [IndexedDB cache](docs/offline.md) can
  replay previously loaded public tiles, styles, sprites and GeoJSON.
- **Rendering under load.** [Worker processing and adaptive resolution](docs/maplibre.md#rendering-under-load)
  let applications move GeoJSON preparation off the main thread and reduce
  the rendering cost of panning on high-density screens.
- **Typed.** TypeScript declarations cover the core, every optional module
  and the CommonJS and native ES module bundle entry points.

| | microMap 0.6 | MapLibre GL JS 6 |
| --- | --- | --- |
| Download (min+gzip, general-purpose bundle) | ~125 KB | ~156 KB (main + worker) |
| Raster-only map | ~16 KB | ~156 KB |
| Runtime dependencies | none | several |
| Rendering | Canvas 2D tiles, CSS 3D compositing, WebGL for buildings | WebGL / WebGPU |
| Perspective pitch | up to 85°, sky and fog | up to 85°, sky, fog, terrain |
| Hillshade, colour relief (`raster-dem`) | yes | yes |
| Globe projection, 3D terrain | not yet | yes |
| Text | browser fonts, labels curved along lines | SDF glyphs, curved labels |

## Install

```sh
npm install @karte.bayern/micromap
```

| Entry point | Use |
| --- | --- |
| `@karte.bayern/micromap/bundle` | ES module with MapLibre-style named exports (`Map`, `Marker`, …) |
| `@karte.bayern/micromap/maplibre` | The same API as a CommonJS module sharing the separately imported modules |
| `@karte.bayern/micromap` | The core camera and raster map, `microMap(container, options)` |
| `@karte.bayern/micromap/vector-tools` | Tree-shakable native ES module for MVT decoding, expressions and basic styles without a DOM |
| `@karte.bayern/micromap/<module>` | Optional modules: `vector`, `geojson`, `ui`, `camera`, `raster`, `pmtiles`, … |

Without a bundler, load `dist/micromap.min.js` (classic script, global
`microMap` with `microMap.Map`, `microMap.Marker`, …) or import
`dist/micromap.mjs` from a CDN. The raster core alone is `lib/microMap.min.js`:

```html
<div id="map" style="height:420px"></div>
<script src="https://unpkg.com/@karte.bayern/micromap/lib/microMap.min.js"></script>
<script>
  microMap('#map', {
    tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    center: [12.491, 48.63], zoom: 12, pitch: 45
  });
</script>
```

Tile and style providers must allow your requests (CORS) and require their
attribution; the map shows the attribution of the sources a style uses.

## Documentation

- [Migrating from MapLibre GL JS](docs/maplibre.md) and [tested compatibility matrix](docs/compatibility.md)
- [Offline map caching](docs/offline.md)
- [Core API](docs/reference.md) — camera, raster tiles, events, limits
- [Optional modules](docs/modules.md) — vector styles, GeoJSON, UI, PMTiles…
- [Elevation and heatmap layers](docs/modules.md#elevation-and-heatmap-style-layers) — DEM encodings and style examples
- [Data formats](docs/modules.md#data-formats) — TopoJSON, OSM/Overpass and GeoJSON Text Sequences imports
- [OSM and Bayern sources](docs/modules.md#osm-and-bayern-sources) — official tile presets, OSM/Overpass imports and a combined demo
- [Demos](https://github.com/Karte-Bayern/microMap/tree/main/demo)
- [Offline browser checks and benchmarks](docs/benchmarks.md)

## Development

Use Node.js 22 or newer:

```sh
npm ci
npm run check
make serve
```

`npm run check` regenerates the release bundles, verifies their size budgets,
runs the tests, type-checks the declarations and installs the packed tarball.
The generated all-in-one files under `dist/` are created for the package build
and are not part of the source repository. Edit vector renderer sources in
`src/vector/*.mjs`. The build generates `lib/microMap.vector.js` for script
and CommonJS users. After editing modules run `npm run build`. Use
`npm run check:browser` for local Canvas pixel checks and pan benchmarks.
The build refreshes the gzip sizes on `index.html`. Run
`node tools/build.mjs --check` to check the generated files without writing.
The browser suite uses Chromium. The Node suite simulates the DOM and Canvas.
Test files run serially so their simulated animation timers do not compete
across processes on busy machines.

With the local server running, open `test/terrain-browser.html` for pixel checks
of hillshade, colour relief and heatmaps, including rotation, pitch, style
updates and missing elevation data. Add `?min=1` to check the minified scripts.
`test/terrain-real-browser.html` combines real JAXA elevation tiles around
Innsbruck with OpenFreeMap Liberty/Bright and a deterministic 3,000-point
heatmap. It includes pitch/rotation controls, source error reporting and a
rotation benchmark. Run benchmarks in a visible browser with other CPU-heavy
work paused; public tile services and cold caches affect initial load times.

microMap.js is developed in the [Karte.Bayern](https://karte.bayern/) project
([GitHub](https://github.com/Karte-Bayern)) and maintained by
[Simon Waldherr](https://github.com/SimonWaldherr/). Issues and contributions
are welcome. [MIT license](LICENSE); map data and imagery have separate licenses.
