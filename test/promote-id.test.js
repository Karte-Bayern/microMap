'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vector = require('../lib/microMap.vector.js');

function element() {
  const context = new Proxy({}, { get: (target, key) => key in target ? target[key] : () => {} });
  return {
    style: {}, clientWidth: 256, clientHeight: 256, setAttribute() {}, getContext: () => context,
    appendChild(child) { child.parentNode = this; }, removeChild(child) { child.parentNode = null; }
  };
}
const original = { document: global.document, Worker: global.Worker };
global.document = { createElement: element };
const jobs = [];
global.Worker = class {
  addEventListener(type, handler) { this[type] = handler; }
  postMessage(data) {
    jobs.push(data.geojson ? 'geojson' : 'mvt');
    const reply = vector.workerMessage(structuredClone(data));
    const message = structuredClone(reply.message, { transfer: reply.transfer });
    queueMicrotask(() => this.message({ data: message }));
  }
  terminate() {}
};
test.after(() => Object.assign(global, original));

function scene(t, sources, layers, options = {}) {
  const container = element();
  const map = {
    getContainer: () => container, getZoom: () => 0,
    getCameraState: () => ({ center: [0, 0], zoom: 0, worldSize: 512, width: 256, height: 256 }),
    on() { return this; }, off() { return this; },
    unproject: ([x, y]) => [(x - 128) * 360 / 512, Math.atan(Math.sinh((128 - y) * 2 * Math.PI / 512)) * 180 / Math.PI]
  };
  const layer = vector(map, { tiles: false, tileBuffer: 0, style: { version: 8, sources, layers }, ...options });
  t.after(() => layer.destroy());
  return layer;
}
async function settle(layer) {
  const deadline = Date.now() + 2000;
  while (!layer.areTilesLoaded() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(layer.areTilesLoaded(), 'tiles loaded and rendered');
}
const point = (id, properties, lng = 0) => ({ type: 'Feature', id, properties, geometry: { type: 'Point', coordinates: [lng, 0] } });
const circle = { id: 'dot', type: 'circle', source: 'places',
  paint: { 'circle-radius': ['case', ['boolean', ['feature-state', 'selected'], false], 20, 5] } };
const ids = features => features.map(feature => feature.id);

test('GeoJSON promoteId is shared by queries, filters and state without modifying the source', async t => {
  const data = { type: 'FeatureCollection', features: [point(1, { code: 'square' }), point(2, { code: 0 }, 40), point(3, {}, -40)] };
  const input = structuredClone(data);
  const layer = scene(t, { places: { type: 'geojson', data, promoteId: 'code' } }, [circle]);
  await settle(layer);
  assert.deepEqual(ids(layer.querySourceFeatures('places')), ['square', 0, 3]);
  assert.deepEqual(ids(layer.querySourceFeatures('places', { filter: ['==', ['id'], 0] })), [0]);
  assert.deepEqual(ids(layer.queryRenderedFeatures([128, 128])), ['square']);
  assert.deepEqual(ids(layer.queryRenderedFeatures([185, 128])), [0]);
  assert.deepEqual(ids(layer.queryRenderedFeatures([71, 128])), [3]);
  assert.deepEqual(layer.queryRenderedFeatures([143, 128]), []);
  layer.setFeatureState({ source: 'places', id: 'square' }, { selected: true });
  await settle(layer);
  assert.equal(layer.queryRenderedFeatures([143, 128])[0].state.selected, true, 'state changes the painted radius');
  assert.deepEqual(layer.getSource('places').getData(), input);
  assert.deepEqual(layer.getStyle().sources.places.data, input);
  assert.deepEqual(data, input);

  const replacement = point(1, { code: 0 });
  layer.getSource('places').setData(replacement);
  await settle(layer);
  assert.deepEqual(ids(layer.querySourceFeatures('places')), [0]);
  const [hit] = layer.queryRenderedFeatures([128, 128]);
  assert.equal(hit.id, 0);
  assert.deepEqual(hit.state, {});
  assert.deepEqual(layer.queryRenderedFeatures([143, 128]), []);
  assert.equal(replacement.id, 1);
});

test('worker-prepared GeoJSON replacements retain promoted IDs, including cluster leaves', async t => {
  const data = { type: 'FeatureCollection', features: [point(4, { code: 0 }), point(5, { code: 'second' })] };
  const layer = scene(t, { places: { type: 'geojson', cluster: true, promoteId: 'code', data: point(3, {}),
    clusterProperties: { selected: ['any', ['==', ['id'], 'second']] } } }, [circle],
    { worker: '/worker.js' });
  const source = layer.getSource('places');
  const before = jobs.length;
  await source.setDataAsync(data);
  await settle(layer);
  assert.deepEqual(jobs.slice(before), ['geojson']);
  const [cluster] = layer.querySourceFeatures('places');
  assert.equal(cluster.properties.point_count, 2);
  assert.equal(cluster.properties.selected, true);
  assert.deepEqual(ids(await source.getClusterLeaves(cluster.properties.cluster_id, 2, 0)), [0, 'second']);
  assert.deepEqual(ids(source.getData().features), [4, 5]);
  assert.deepEqual(ids(data.features), [4, 5]);
});

// Two real protobuf layers. A tagged point at the tile centre has a string
// name and numeric zero. The second point carries only its native ID.
function tileLayer(name, id) {
  const bytes = (tag, values) => [tag, values.length, ...values];
  const text = (tag, value) => bytes(tag, Buffer.from(value));
  return bytes(26, [
    ...text(10, name),
    ...bytes(18, [8, id, ...bytes(18, [0, 0, 1, 1]), 24, 1, ...bytes(34, [9, 128, 32, 128, 32])]),
    ...bytes(18, [8, id + 1, 24, 1, ...bytes(34, [9, 128, 40, 128, 32])]),
    ...text(26, 'name'), ...text(26, 'code'), ...bytes(34, text(10, name)), ...bytes(34, [40, 0]),
    40, 128, 32, 120, 2
  ]);
}
for (const worker of [false, '/worker.js']) {
  test('MVT promotes by string and by source-layer independently with worker ' + !!worker, async t => {
    const bytes = Uint8Array.from([...tileLayer('shops', 7), ...tileLayer('stops', 11)]);
    const input = bytes.slice();
    const tiles = '/{z}/{x}/{y}.pbf';
    const sources = {
      first: { type: 'vector', tiles: [tiles], promoteId: 'name' },
      other: { type: 'vector', tiles: [tiles], promoteId: { shops: 'code', stops: 'missing' } }
    };
    const layers = Object.keys(sources).flatMap(source => ['shops', 'stops'].map(name =>
      ({ ...circle, id: source + '-' + name, source, 'source-layer': name })));
    const before = jobs.length;
    const layer = scene(t, sources, layers, { tiles, worker, fetch: async () => new Response(bytes) });
    await settle(layer);
    assert.deepEqual(jobs.slice(before), worker ? ['mvt', 'mvt'] : []);
    assert.deepEqual(ids(layer.querySourceFeatures('first')), ['shops', 8, 'stops', 12]);
    assert.deepEqual(ids(layer.querySourceFeatures('other')), [0, 8, 11, 12]);
    assert.deepEqual(ids(layer.queryRenderedFeatures([128, 128], { layers: ['first-stops'] })), ['stops']);
    assert.deepEqual(ids(layer.queryRenderedFeatures([128, 128], { layers: ['other-stops'] })), [11]);
    layer.setFeatureState({ source: 'other', sourceLayer: 'shops', id: 0 }, { selected: true });
    await settle(layer);
    const [hit] = layer.queryRenderedFeatures([143, 128], { layers: ['other-shops'] });
    assert.equal(hit.id, 0);
    assert.equal(hit.state.selected, true);
    assert.deepEqual(layer.queryRenderedFeatures([143, 128], { layers: ['first-shops'] }), []);
    assert.deepEqual(bytes, input);
  });
}

test('reusing a source id drops old handles, cached geometry and feature state', async t => {
  const tiles = '/{z}/{x}/{y}.pbf';
  const layer = scene(t, {
    base: { type: 'vector', tiles: [tiles] },
    places: { type: 'geojson', data: point(5, { name: 'before' }) }
  }, [circle], { tiles, fetch: async () => new Response(new Uint8Array()) });
  await settle(layer);
  const old = layer.getSource('places');
  layer.setFeatureState({ source: 'places', id: 5 }, { selected: true });
  assert.equal(layer.queryRenderedFeatures([128, 128])[0].properties.name, 'before');
  layer.removeLayer('dot').removeSource('places');
  layer.addSource('places', { type: 'geojson', data: point(5, { name: 'after', meta: { rank: 2 } }) });
  layer.addLayer(circle);
  old.setData(point(9, {}));
  assert.equal(await old.setDataAsync(point(7, {})), false);
  assert.equal(old.getData(), undefined);
  await settle(layer);
  const [hit] = layer.queryRenderedFeatures([128, 128]);
  assert.equal(hit.id, 5);
  assert.equal(hit.properties.name, 'after');
  assert.deepEqual(hit.state, {});
  hit.properties.meta.rank = 100;
  assert.equal(layer.queryRenderedFeatures([128, 128])[0].properties.meta.rank, 2);
});

test('primary vector source serialization reflects the active tile URL', async t => {
  const layer = scene(t, { base: { type: 'vector', url: '/base.json' } }, [],
    { tiles: '/base/{z}/{x}/{y}.pbf', fetch: async () => new Response(new Uint8Array()) });
  const base = layer.getSource('base');
  assert.deepEqual(base.tiles, ['/base/{z}/{x}/{y}.pbf']);
  base.setTiles(['/tiles/{z}/{x}/{y}.pbf']);
  assert.deepEqual(base.serialize().tiles, ['/tiles/{z}/{x}/{y}.pbf']);
  await settle(layer);
});
