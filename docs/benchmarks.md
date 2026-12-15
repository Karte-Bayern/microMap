# Browser checks and GeoJSON benchmarks

Run from the repository root with Node.js 22 or newer.

```sh
npm ci
npx playwright install chromium
npm run build
npm run check:browser
```

The install step downloads the browser paired with the locked Playwright
version. On Linux, use `npx playwright install --with-deps chromium` to install
system libraries as well. Outside CI, the runner will use an installed Google
Chrome if Playwright's Chromium is missing.

The checks run offline. Playwright serves local files directly from the
checkout, without a web server, tile downloads, or API keys. The raster and
vector smoke tests run the minified scripts. Consumer, terrain, offline
cache, offline map and worker tests run both source and minified scripts.
Consumer and worker tests use a device scale factor of 2 to exercise the
pixel-ratio caps and adaptive resolution. Other pages use 1. The
[compatibility checks](compatibility.md) exercise the built ES module.

The runner writes `browser-results/report.json`. The Pages workflow runs the
checks once on Node.js 22 and uploads this file as the `browser-results`
artifact, including after failed assertions. Failed checks, unexpected
requests, browser errors and timeouts fail the run. Timings are descriptive.

## Reading the results

`node bench/spatial-index.mjs` compares the same 80 newly visible tiles
with and without an index over 50,000 points. It checks feature IDs and
order for every tile and reports projection and index construction costs,
then median and p95 selection times after ten warm-ups. These CPU timings
exclude Canvas and network activity.

`bench/geojson-pan.html` exercises the minified vector renderer with circle
and heatmap layers. Each run uses the same seeded corridor of 9,920 GeoJSON
points. A 768 × 512 viewport at zoom 8 shows 960 points. Each eastward pan
moves 256 pixels and replaces one third of the visible points. The second
run of each layer adds 25,000 points that remain outside the entire route.
The benchmark checks two pixels per view to catch missing or stale frames.

The initial draw and four warm-up pans are excluded. Each entry under
`benchmark.scenarios` summarizes 24 measured pans with the median and the
nearest-rank 95th percentile, in milliseconds.

| Metric | What it measures |
| --- | --- |
| `renderMs` | Time reported by the vector renderer for the final draw of the pan, excluding the benchmark's pixel readback. |
| `panToPixelMs` | Elapsed time from setting the center to reading a rendered pixel. This includes animation-frame scheduling and Canvas readback. |

Compare runs made with the same browser version, machine and workload. Use
the reported `channel` and `browser` fields to identify the browser. Background
tasks and the display refresh rate can affect the measurements. The fixture
can also be opened through the local development server at
`/bench/geojson-pan.html`. Keep that tab visible until the JSON appears.

## Adding a regression page

Add the path to `pages` in `tools/browser-check.mjs`. Serve all inputs from
the repository or generate them in memory. Write one line starting with
`PASS` or `FAIL` per check in `#result`, then set the document title to
`PASS` or `FAIL`. Add a separate path with `?min=1` for pages that switch
to the generated scripts using that parameter.
