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
vector smoke tests run the minified scripts. Consumer, terrain, heatmap, offline
cache, offline map and worker tests run both source and minified scripts.
Consumer and worker tests use a device scale factor of 2 to exercise the
pixel-ratio caps and adaptive resolution. Other pages use 1. The
[compatibility checks](compatibility.md) exercise the built ES module.

The runner writes `browser-results/report.json`. The Pages workflow runs the
checks once on Node.js 22 and uploads this file as the `browser-results`
artifact, including after failed assertions. Failed checks, unexpected
requests, browser errors and timeouts fail the run. Timings are descriptive.

## Reading the results

The following local benchmarks accept an optional final argument for
comparing a previous build on the same machine. Run each command once
without that argument for the current checkout.

| Command | Workload | Optional argument |
| --- | --- | --- |
| `node --expose-gc bench/geojson-source.mjs` | 20,000 points, synchronous replacement, asynchronous replacement and parsing local JSON in a Node worker. Median of nine runs after three warm-ups. | Path to another checkout with `src/vector` |
| `node bench/mvt-decode.mjs` | Decode 12,000 points or 3,000 lines with 48 segments. Verify IDs, tags and coordinate counts. | Path to `lib/microMap.vector.js` |
| `node bench/query-points.cjs` | Pick from 20,000 points with and without a property filter. Check the resulting ID sums. | Path to `lib/microMap.vector.js` |
| `node bench/heatmap-bench.cjs` | Colour synthetic density bytes for one stamp and for a full canvas. Report pixels read and JavaScript time. | Path to `lib/microMap.heatmap.js` |

These timings exclude network latency and browser compositing. For real
Canvas output, the browser checks cover clipping, filtering, colours and
clearing stale heatmap pixels at both script sizes.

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

## Local comparison of 0.6.0 and 0.6.1

The table gives the median of five run medians on macOS arm64 with Node
26.15.0. The order of the two builds alternated between runs. Both used the
same inputs and unminified scripts. The baseline was commit `2135c9e`.

| Workload | 0.6.0 | 0.6.1 | Time saved |
| --- | ---: | ---: | ---: |
| Decode 12,000 MVT points | 4.31 ms | 1.98 ms | 54% |
| Decode 3,000 MVT lines | 3.68 ms | 3.27 ms | 11% |
| Pick a point | 1.12 ms | 0.57 ms | 49% |
| Pick a point with a property filter | 1.47 ms | 0.56 ms | 62% |
| GeoJSON `setData` | 42.71 ms | 30.70 ms | 28% |
| GeoJSON `setDataAsync` | 170.84 ms | 68.80 ms | 60% |
| GeoJSON from a local JSON response | 134.94 ms | 82.91 ms | 39% |

In Chrome 158, painting the standalone heatmap during a pan took 3.9 ms
and 1.2 ms respectively for four points, or 13.7 ms and 10.1 ms for 4,000.
These are median draw times for 36 paired frames after eight warm-ups at
1024 × 640, pixel ratio 1, resolution 1 and radius 24. Nine comparisons
across clipping, density and time ranges produced identical RGBA pixels.
Timings describe these fixtures on one machine. They exclude data import
for the heatmap and do not predict frame rates for an entire application.

## Adding a regression page

Add the path to `pages` in `tools/browser-check.mjs`. Serve all inputs from
the repository or generate them in memory. Write one line starting with
`PASS` or `FAIL` per check in `#result`, then set the document title to
`PASS` or `FAIL`. Add a separate path with `?min=1` for pages that switch
to the generated scripts using that parameter.
