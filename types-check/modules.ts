// Compile against the package subpaths, including both CommonJS and ES imports.
import microMap = require('@karte.bayern/micromap');
import vector = require('@karte.bayern/micromap/vector');
import geojson = require('@karte.bayern/micromap/geojson');
import ui = require('@karte.bayern/micromap/ui');
import camera = require('@karte.bayern/micromap/camera');
import compose = require('@karte.bayern/micromap/compose');
import field = require('@karte.bayern/micromap/field');
import measure = require('@karte.bayern/micromap/measure');
import inspect = require('@karte.bayern/micromap/inspect');
import exporter = require('@karte.bayern/micromap/export');
import PMTiles = require('@karte.bayern/micromap/pmtiles');
import mmt = require('@karte.bayern/micromap/mmt');
import mlt = require('@karte.bayern/micromap/mlt');
import graticule = require('@karte.bayern/micromap/graticule');
import heatmap = require('@karte.bayern/micromap/heatmap');
import scenario = require('@karte.bayern/micromap/scenario');
import network = require('@karte.bayern/micromap/network');
import raster = require('@karte.bayern/micromap/raster');
import webgl = require('@karte.bayern/micromap/webgl');
import offline = require('@karte.bayern/micromap/offline');
import blueStyle from '@karte.bayern/micromap/styles/karte-bayern-blue';
import bundle = require('@karte.bayern/micromap/bundle');
import engine, { Map as BundleMap, type MapOptions } from '@karte.bayern/micromap/bundle';
import type { default as esmEngine, microMap as esmCore } from '@karte.bayern/micromap/bundle' with { 'resolution-mode': 'import' };
import { vector as bundledVector, geojson as overlay, export as png, ui as controls,
  raster as imagery, pmtiles as Archive, compose as combine, camera as animate } from '@karte.bayern/micromap/bundle';

declare const map: microMap.MicroMap;
declare const bytes: Uint8Array;
declare const decoder: mlt.Decoder;

const coreOptions: bundle.CoreOptions = { tiles: false };
const coreMap: microMap.MicroMap = bundle('#map', coreOptions);
const mapOptions: bundle.MapOptions = { container: 'map' };
const bundledMap: bundle.Map = new bundle.Map(mapOptions);
const bundledMarker: bundle.Marker = new bundle.Marker().addTo(bundledMap);
// In 0.3 a CommonJS default import used core options and the named
// MapOptions described the MapLibre constructor. Check both without narrowing.
function makeCore(options: engine.MapOptions): bundle.MicroMap {
  return engine('#map', options);
}
function makeFacade(options: MapOptions): bundle.Map {
  return new BundleMap(options);
}
const defaultExport: typeof bundle = bundle.default;
const point: bundle.microMap.Point = [12, 48];
const previousConfig: bundle.default.MapOptions = { tiles: false };
const saved: engine.CameraState = {
  center: [12, 48], zoom: 5, minZoom: 0, maxZoom: 20, zoomSnap: 1, bearing: 0, pitch: 0,
  width: 800, height: 600, tileSize: 256, worldSize: 8192, maxPitch: 60, fov: 1, cameraDistance: 500, horizonRow: 0
};
const currentLimit: number = makeCore(previousConfig).getCameraState().minPitch;
// @ts-expect-error CommonJS has no runtime microMap alias.
bundle.microMap;
async function checkESModule(options: esmCore.MapOptions, config: esmEngine.MapOptions) {
  const esm = await import('@karte.bayern/micromap/bundle');
  const core: typeof esm.microMap = esm.default;
  const bare: esmCore.MicroMap = core('#map', options);
  const snapshot: esmCore.CameraState = saved;
  const tilePixel: esmCore.Point = point;
  const renderer: vector.Renderer = core.vector(bare, { tiles: false });
  const facade: bundle.Map = new esm.Map(config);
  new esm.Marker().addTo(facade);
  // @ts-expect-error The ES module namespace is not callable.
  esm('#map', coreOptions);
  // @ts-expect-error Marker is a named export only.
  core.Marker;
}

const center: microMap.LonLat = [11.5, 48.1];
const archive: PMTiles = new PMTiles('/map.pmtiles');
const style = blueStyle({ theme: 'night', showOutdoorPaths: true });
const layer: vector.Renderer = bundledVector(map, { ...archive.vectorOptions(), style, maxCacheTiles: 128, adaptiveQuality: { targetFrameMs: 16 } });
const pixelRatio: number = layer.getPixelRatio();
layer.on('tileload', event => event.target.getRenderStats().cachedTiles + event.z);
const tile: vector.Tile = vector.decodeMVT(bytes, { maxFeatures: 500 });
const names: string[] = tile.layers.map(item => item.name);
const { message } = vector.workerMessage({ id: 2, geojson: { data: { type: 'Point', coordinates: center } } });
if ('source' in message) {
  const parts: Float64Array[] = message.source.features[0].parts;
}
layer.setStyle((source, feature, zoom) => source === 'place' && zoom > 5 ?
  { type: 'symbol', text: String(feature.properties.name) } : null);
layer.setStyle(style).addSource('points', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
const source = layer.getSource('points');
if (source?.type === 'geojson') {
  const updated: Promise<boolean> = source.setDataAsync('/points.geojson');
}
const hits: vector.RenderedFeature[] = layer.queryRenderedFeatures([[4, 8], [90, 60]], { radius: 2 });
const reports: string[] = blueStyle.validateTileJSON(layer.getTileJSON()).errors;
const archiveId: number = Archive.tileID(0, 0, 0);
archive.getTile(0, 0, 0).then(tile => tile?.data.byteLength);
const cache = offline({ name: 'imagery', mode: 'cache-first' });
const rasterLayer: raster.Renderer = imagery(map, { maxTiles: 64, offline: cache });
rasterLayer.addSource('aerial', PMTiles('/aerial.pmtiles').rasterSource())
  .addLayer({ id: 'photos', type: 'raster', source: 'aerial' }).setPaintProperty('photos', 'raster-opacity', 0.6);
mmt(map, { tiles: '/{z}/{x}/{y}.mmt', style }).redraw();
const geometry: microMap.Point[][] = mmt.decode(bytes).layers[0].features[0].parts;
mlt(map, { tiles: '/{z}/{x}/{y}.mlt' }, decoder).getRenderStats();
const normalized: vector.DecodedTile = mlt.normalize([{ name: 'places', getFeatures: () => [] }]);

const places: geojson.Overlay = overlay(map, { maxDpr: 2 });
places.addSource('stops').addLayer({ id: 'dots', type: 'circle', source: 'stops' });
places.getSource('stops')?.updateData({ add: [
  { type: 'Feature', id: 1, geometry: { type: 'Point', coordinates: center }, properties: {} }
] });
places.on('click', 'dots', event => event.features.map(hit => hit.layer.id));
const view: camera.Adapter = animate(map).flyTo({ center, zoom: 12, speed: 2 });
view.easeTo({ around: center, zoom: 13 });
const facade: compose.Facade = combine(map, {
  vector: layer, overlays: places, camera: view, offline: cache, transformRequest: url => ({ url })
});
facade.on('mousemove', 'dots', event => event.point.x + event.lngLat.lat);
facade.on('click', 'dots', event => event.features.map(feature => feature.layer.id));
facade.setCenter(center).fitBounds([11, 48, 12, 49], { padding: { left: 20 } });
const marker: ui.Marker = new controls.Marker().setLngLat(center).bindTooltip('Station').addTo(facade);
ui.layerGroup([marker, ui.marker([48, 11])]).addTo(map);
ui.addControl(map, ui.control.coordinates({ precision: 4 }), 'bottomleft');
facade.addControl(new ui.NavigationControl({ showCompass: false }));
const editor = field(map, { overlay: places, historyLimit: 10 });
const id = editor.addPoint(center, { label: 'Station' });
if (id !== null) editor.update(id, { properties: { label: 'West' } });
const issues: inspect.Issue[] = inspect(editor.getData()).issues;
const length: number | undefined = measure(map, { overlay: places }).line(center, [12, 49])?.distanceMeters;
const canvas: HTMLCanvasElement = png.capture(facade, { scale: 2 });
const download: Promise<Blob> = exporter.download(map, { filename: 'map.png' });
graticule(map, { interval: 1, dash: [2, 4] }).redraw();
heatmap(map, { data: [{ coordinates: center, time: 100, weight: 2 }] })
  .setTimeRange([0, 200]).setPaint({ radius: 24 });
webgl(map, { render(state) {
  state.gl.clear(state.gl.COLOR_BUFFER_BIT);
  if (state.renderer === 'webgl2') state.gl.bindVertexArray(null);
} });

scenario({ duration: 1000, entities: [{ id: 'bus', position: center }] })
  .on('tick', event => event.snapshot.entities.map(entity => entity.coordinates)).seek(50);
const graph = network({ nodes: [{ id: 'A', coordinates: center }, { id: 'B', position: [12, 49] }],
  edges: [{ from: 'A', to: 'B', cost: 5 }] });
const path: network.Route | null = graph.route('A', 'B', { cost: edge => edge.distance });
const reachable: network.Reachable = graph.reachable(center, { maxCost: 10 });
places.getSource('stops')?.setData(reachable);

// @ts-expect-error Vector tiles require a URL template, a function or false.
vector(map, { tiles: true });
// @ts-expect-error Added features must have an ID.
places.getSource('stops')?.updateData({ add: [{ type: 'Feature', geometry: null, properties: {} }] });
// @ts-expect-error The WMS source requires a URL.
rasterLayer.addSource('invalid', { type: 'wms' });
// @ts-expect-error Reachability requires a maximum cost.
graph.reachable('A', { cost: 'time' });
// @ts-expect-error Only the available style themes are allowed.
blueStyle({ theme: 'unknown' });
