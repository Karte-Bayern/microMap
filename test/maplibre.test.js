'use strict';

// The MapLibre-shaped entry point: new Map({ container, style }) loads a
// whole style, fires MapLibre's lifecycle events and exposes its API.
const test = require('node:test');
const assert = require('node:assert/strict');

class ClassList {
  constructor() { this.names = []; }
  add(name) { if (!this.names.includes(name)) this.names.push(name); }
  remove(name) { this.names = this.names.filter(entry => entry !== name); }
  contains(name) { return this.names.includes(name); }
  toggle(name, force) { const on = force == null ? !this.contains(name) : force; if (on) this.add(name); else this.remove(name); return on; }
  set(value) { this.names = String(value).split(/\s+/).filter(Boolean); }
  toString() { return this.names.join(' '); }
}

class FakeEvent {
  constructor(type, init) {
    Object.assign(this, { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 0, clientY: 0, key: '' }, init);
    this.type = type;
    this.defaultPrevented = false;
    this.stopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

class Node {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.style = { cssText: '' };
    this.attributes = Object.create(null);
    this.listeners = Object.create(null);
    this.classList = new ClassList();
    this.clientWidth = 0;
    this.clientHeight = 0;
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    this.textContent = '';
    this.innerHTML = '';
    this.disabled = false;
  }
  get className() { return this.classList.toString(); }
  set className(value) { this.classList.set(value); }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  appendChild(child) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = this; this.children.push(child); return child; }
  insertBefore(child, reference) {
    if (!reference) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.splice(this.children.indexOf(reference), 0, child);
    return child;
  }
  removeChild(child) { const index = this.children.indexOf(child); if (index > -1) this.children.splice(index, 1); child.parentNode = null; return child; }
  replaceChild(next, old) { const index = this.children.indexOf(old); this.children[index] = next; next.parentNode = this; old.parentNode = null; return old; }
  contains(node) { for (let current = node; current; current = current.parentNode) if (current === this) return true; return false; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  removeAttribute(name) { delete this.attributes[name]; }
  hasAttribute(name) { return name in this.attributes; }
  addEventListener(type, listener) { (this.listeners[type] || (this.listeners[type] = [])).push(listener); }
  removeEventListener(type, listener) { const list = this.listeners[type] || []; const index = list.indexOf(listener); if (index > -1) list.splice(index, 1); }
  dispatch(type, init) {
    const event = new FakeEvent(type, init);
    event.target = this;
    for (let node = this; node && !event.stopped; node = node.parentNode) {
      for (const listener of (node.listeners[type] || []).slice()) {
        if (typeof listener === 'function') listener.call(node, event);
        else listener.handleEvent(event);
      }
    }
    return event;
  }
  getBoundingClientRect() { return this.rect || { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight }; }
  focus() { this.ownerDocument.activeElement = this; }
  setPointerCapture() {}
  releasePointerCapture() {}
  getContext() {
    return new Proxy({}, { get: (target, key) => key in target ? target[key] : () => ({ width: 10 }), set: (target, key, value) => { target[key] = value; return true; } });
  }
}

const documentNode = {
  activeElement: null,
  createElement(tag) { return new Node(tag, documentNode); },
  createElementNS(namespace, tag) { return new Node(tag, documentNode); },
  createTextNode(value) { return { nodeType: 3, textContent: String(value), parentNode: null }; },
  addEventListener() {},
  removeEventListener() {}
};
documentNode.head = new Node('head', documentNode);

const saved = {};
for (const name of ['document', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'devicePixelRatio', 'matchMedia', 'navigator']) saved[name] = Object.getOwnPropertyDescriptor(global, name);
global.document = documentNode;
global.getComputedStyle = () => ({ position: 'relative' });
global.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 4);
global.cancelAnimationFrame = clearTimeout;
global.devicePixelRatio = 1;


const microMap = require('../lib/microMap.js');
const microMapVector = require('../lib/microMap.vector.js');
const maplibre = require('../lib/microMap.maplibre.js');
const packageVersion = require('../package.json').version;

test.after(() => {
  for (const name in saved) {
    if (saved[name]) Object.defineProperty(global, name, saved[name]);
    else delete global[name];
  }
});

test('MapLibre facade reports the package version', () => {
  assert.equal(maplibre.version, packageVersion);
  assert.equal(maplibre.getVersion(), packageVersion);
});

test('quality DPR caps agree with the reported ratio and canvas allocation', async () => {
  const before = global.devicePixelRatio;
  try {
    global.devicePixelRatio = 3;
    for (const ratio of [1, 1.5, 2]) {
      const { map, container } = createMap({ pixelRatio: ratio });
      try {
        const deadline = Date.now() + 2000;
        while (!map.loaded() && Date.now() < deadline) await wait(5);
        assert.ok(map.loaded());
        assert.equal(map.getPixelRatio(), ratio);
        assert.equal(map.getCanvas().width, Math.round(container.clientWidth * ratio));
        assert.equal(map.getCanvas().height, Math.round(container.clientHeight * ratio));
      } finally { map.remove(); }
    }
  } finally { global.devicePixelRatio = before; }
});

const wait = (milliseconds = 30) => new Promise(resolve => setTimeout(resolve, milliseconds));

// A tiny MVT tile with one road; enough to exercise loading and queries.
function varint(value) {
  const bytes = [];
  do { const next = value % 128; value = Math.floor(value / 128); bytes.push(value ? next + 128 : next); } while (value);
  return bytes;
}
function field(number, wire, payload) { return [...varint(number * 8 + wire), ...payload]; }
function bytesField(number, payload) { return field(number, 2, [...varint(payload.length), ...payload]); }
function text(value) { return [...Buffer.from(value)]; }
function roadTile() {
  const geometry = [9, 0, 4096, 10, 8192, 0].flatMap(varint);
  const feature = [...field(1, 0, varint(1)), ...bytesField(2, [0, 0]), ...field(3, 0, varint(2)), ...bytesField(4, geometry)];
  const layer = [...bytesField(1, text('roads')), ...bytesField(2, feature), ...bytesField(3, text('class')),
    ...bytesField(4, bytesField(1, text('primary'))), ...field(5, 0, varint(4096)), ...field(15, 0, varint(2))];
  return Uint8Array.from(bytesField(3, layer)).buffer;
}

function response(body) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body), arrayBuffer: () => Promise.resolve(body) });
}

function style() {
  return {
    version: 8,
    center: [11.5, 48.1],
    zoom: 9,
    sources: {
      base: { type: 'vector', url: 'https://tiles.test/tiles.json' },
      extra: { type: 'vector', tiles: ['https://extra.test/{z}/{x}/{y}.pbf'], maxzoom: 10 },
      places: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      picture: { type: 'image', url: 'https://image.test/plan.png', coordinates: [[11, 48.2], [11.2, 48.2], [11.2, 48], [11, 48]] }
    },
    sky: { 'sky-color': '#123456' },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#f0ede5' } },
      { id: 'roads', type: 'line', source: 'base', 'source-layer': 'roads', paint: { 'line-color': '#c00', 'line-width': 4 } },
      { id: 'extra-roads', type: 'line', source: 'extra', 'source-layer': 'roads', paint: { 'line-color': '#00c' } },
      { id: 'plan', type: 'raster', source: 'picture' }
    ]
  };
}

function createMap(options = {}) {
  const container = new Node('div', documentNode);
  container.clientWidth = 400;
  container.clientHeight = 300;
  const requests = [];
  const map = new maplibre.Map({
    container,
    style: style(),
    webgl: false,
    fetch(url) {
      requests.push(url);
      if (url === 'https://tiles.test/tiles.json') return response({ tilejson: '3.0.0', tiles: ['https://tiles.test/{z}/{x}/{y}.pbf'], maxzoom: 14, attribution: '© Test data' });
      return response(roadTile());
    },
    ...options
  });
  return { container, map, requests };
}

test('new Map() loads a whole MapLibre style and fires its lifecycle events in order', async () => {
  const { map, requests } = createMap();
  const events = [];
  for (const type of ['style.load', 'styledata', 'load', 'idle', 'error']) map.on(type, event => events.push(type + (event.error ? ':' + event.error.message : '')));
  const deadline = Date.now() + 2000;
  while (!events.includes('idle') && Date.now() < deadline) await wait(10);
  assert.deepEqual(events.filter(type => type !== 'styledata').slice(0, 3), ['style.load', 'load', 'idle']);
  assert.equal(map.isStyleLoaded(), true);
  assert.ok(map.loaded());
  // The style's camera applies when the map options do not set one.
  assert.ok(Math.abs(map.getCenter().lng - 11.5) < 1e-9 && Math.abs(map.getCenter().lat - 48.1) < 1e-9);
  assert.equal(map.getZoom(), 9);
  assert.ok(requests.some(url => url.startsWith('https://tiles.test/9/')), 'the base source loads through its TileJSON');
  assert.ok(requests.some(url => url.startsWith('https://extra.test/9/')), 'a second vector source loads too');
  assert.deepEqual(map._vector.getStyleReport().skippedLayers, ['plan'], 'unsupported sources are reported, not fatal');
  assert.equal(map.getSky().skyColor, '#123456');
  assert.deepEqual(map.getStyle().layers.map(layer => layer.id), ['background', 'roads', 'extra-roads']);
  map.remove();
});

test('MapLibre style loading passes TileJSON schemes and explicit overrides to tile requests', async () => {
  const cases = [
    { metadata: 'xyz', expected: 'xyz' },
    { metadata: 'tms', expected: 'tms' },
    { metadata: 'tms', explicit: 'xyz', expected: 'xyz' },
    { metadata: 'xyz', explicit: 'tms', expected: 'tms' }
  ];
  let reference;
  for (const entry of cases) {
    const requests = [];
    const document = { version: 8, sources: { base: { type: 'vector', url: 'https://tiles.test/tiles.json', ...(entry.explicit ? { scheme: entry.explicit } : {}) } },
      layers: [{ id: 'roads', type: 'line', source: 'base', 'source-layer': 'roads' }] };
    const { map } = createMap({ style: document, center: [0, 40], zoom: 3, fetch(url) {
      requests.push(url);
      return response(url.endsWith('tiles.json') ? { tilejson: '3.0.0', scheme: entry.metadata,
        tiles: ['https://tiles.test/{z}/{x}/{y}/{-y}.pbf'], maxzoom: 3 } : roadTile());
    } });
    try {
      const deadline = Date.now() + 2000;
      while (!map.loaded() && Date.now() < deadline) await wait(5);
      assert.ok(map.loaded());
      const tiles = requests.filter(url => url.endsWith('.pbf')).map(url => url.replace('https://tiles.test/', '').split('/'));
      assert.ok(tiles.length > 0);
      if (!reference) reference = tiles;
      assert.deepEqual(tiles.map(parts => parts.slice(0, 2)), reference.map(parts => parts.slice(0, 2)), 'scheme does not change zoom or column');
      for (let i = 0; i < tiles.length; i++) {
        assert.equal(+tiles[i][2], entry.expected === 'tms' ? 7 - +reference[i][2] : +reference[i][2]);
        assert.equal(tiles[i][3], reference[i][3], 'explicit inverted XYZ placeholder is never inverted twice');
      }
      assert.ok(map.querySourceFeatures('base').length > 0, 'the decoder still exposes loaded source features');
    } finally { map.remove(); }
  }
});

test('MapLibre zoom levels: a 512px world, and project/unproject with LngLat objects', async () => {
  const { map } = createMap({ center: { lng: 0, lat: 0 }, zoom: 0 });
  await wait(60);
  const corner = map.project([90, 0]);
  assert.ok(Math.abs(corner.x - (200 + 128)) < 1e-6, 'zoom 0 shows the world 512px wide: ' + corner.x);
  const lngLat = map.unproject({ x: 200, y: 150 });
  assert.ok(lngLat instanceof maplibre.LngLat);
  assert.ok(Math.abs(lngLat.lng) < 1e-9 && Math.abs(lngLat.lat) < 1e-9);
  assert.ok(map.getBounds() instanceof maplibre.LngLatBounds);
  map.remove();
});

test('transformStyle receives the last applied style including edits during overlapping requests', async () => {
  const initial = { version: 8, name: 'first', sources: {}, layers: [{ id: 'bg', type: 'background' }] };
  const { map } = createMap({ style: initial, fetch: () => new Promise(() => {}) });
  try {
    await map.once('load');
    map.setPaintProperty('bg', 'background-color', '#c00');
    map.setStyle('/superseded.json');
    let previous;
    map.setStyle({ version: 8, name: 'last', sources: {}, layers: [] }, {
      transformStyle(before, next) {
        previous = before;
        if (before) next.layers.push(before.layers[0]);
        return next;
      }
    });
    await map.once('style.load');
    assert.equal(previous.name, 'first');
    assert.equal(map.getStyle().name, 'last');
    assert.equal(map.getPaintProperty('bg', 'background-color'), '#c00');
    assert.equal(initial.layers[0].paint, undefined);
  } finally { map.remove(); }
});

test('minPitch constrains style defaults, direct changes, animations and camera resets', async () => {
  const { map } = createMap({ minPitch: 30, style: { version: 8, pitch: 5, sources: {}, layers: [] } });
  try {
    assert.equal(map.getPitch(), 30);
    await map.once('load');
    assert.equal(map.getPitch(), 30);
    map.setMinPitch(35).setPitch(2);
    assert.equal(map.getPitch(), 35);
    map.setPitch(45).easeTo({ pitch: 0, duration: 0 });
    assert.equal(map.getPitch(), 35);
    map.setPitch(40).resetNorthPitch({ duration: 0 });
    assert.equal(map.getPitch(), 35);
    map.setMinPitch(null).jumpTo({ pitch: 5 });
    assert.equal(map.getMinPitch(), 0);
    assert.equal(map.getPitch(), 5);
  } finally { map.remove(); }
});

test('URL GeoJSON updates resume idle after their data arrives', async () => {
  let resolveData;
  const pending = new Promise(resolve => { resolveData = resolve; });
  const { map } = createMap({
    style: { version: 8, sources: { points: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
      layers: [{ id: 'points', type: 'circle', source: 'points' }] },
    fetch: () => pending
  });
  try {
    await map.once('idle');
    assert.equal(map.isSourceLoaded('missing'), false);
    map.addSource('ready', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    let idles = 0;
    map.on('idle', () => idles++);
    map.getSource('points').setData('/points.geojson');
    assert.equal(map.isSourceLoaded('ready'), true);
    assert.equal(map.isSourceLoaded('points'), false);
    await wait(150);
    assert.equal(map.areTilesLoaded(), false);
    assert.equal(map.loaded(), false);
    assert.equal(idles, 0);
    resolveData({ ok: true, json: async () => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } }) });
    const deadline = Date.now() + 2000;
    while (!idles && Date.now() < deadline) await wait(10);
    assert.equal(idles, 1, 'a source-only update starts a new idle cycle');
    assert.equal(map.loaded(), true);
    assert.equal(map.isSourceLoaded('points'), true);
    map.removeSource('ready');
    assert.equal(map.isSourceLoaded('ready'), false);
  } finally { map.remove(); }
});

for (const pitch of [0, 45]) {
  test('isSourceLoaded isolates vector tile requests at pitch ' + pitch, async () => {
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    const document = style();
    document.sources.base = { type: 'vector', tiles: ['https://base.test/{z}/{x}/{y}'] };
    const { map, requests } = createMap({ style: document, center: [0, 0], zoom: 0, pitch,
      fetch(url) {
        requests.push(url);
        return url.startsWith('https://extra.test/') ? delayed : response(roadTile());
      }
    });
    try {
      await map.once('load');
      const deadline = Date.now() + 2000;
      while ((!requests.some(url => url.startsWith('https://extra.test/')) || !map.isSourceLoaded('base')) && Date.now() < deadline) await wait(5);
      assert.ok(requests.some(url => url.startsWith('https://extra.test/')));
      assert.equal(map.isSourceLoaded('base'), true);
      assert.equal(map.isSourceLoaded('places'), true, 'inline GeoJSON without a layer');
      assert.equal(map.isSourceLoaded('extra'), false);
      release(response(roadTile()));
      await map.once('idle');
      assert.equal(map.isSourceLoaded('extra'), true);
    } finally { map.remove(); }
  });
}

test('isSourceLoaded distinguishes raster sources while their images decode', async t => {
  const images = [];
  t.mock.method(documentNode, 'createElement', tag => {
    const node = new Node(tag, documentNode);
    if (tag === 'img') images.push(node);
    return node;
  });
  const { map } = createMap({ style: { version: 8, sources: {}, layers: [] } });
  try {
    await map.once('load');
    for (const id of ['a', 'b']) {
      map.addSource(id, { type: 'raster', tiles: ['/' + id + '/{z}/{x}/{y}'], maxzoom: 0 });
      map.addLayer({ id, type: 'raster', source: id });
    }
    const deadline = Date.now() + 2000;
    while (images.length < 2 && Date.now() < deadline) await wait(5);
    assert.equal(images.length, 2);
    assert.equal(map.isSourceLoaded('a'), false);
    images.find(image => image.src.startsWith('/a/')).onload();
    assert.equal(map.isSourceLoaded('a'), true);
    assert.equal(map.isSourceLoaded('b'), false);
    images.find(image => image.src.startsWith('/b/')).onload();
    assert.equal(map.isSourceLoaded('b'), true);
  } finally { map.remove(); }
});

test('sources, layers, events and controls work after load as in MapLibre', async () => {
  const { map } = createMap();
  await map.once('load');
  map.addSource('route', { type: 'geojson', data: { type: 'Feature', properties: { name: 'A' }, geometry: { type: 'LineString', coordinates: [[11.4, 48.1], [11.6, 48.1]] } } });
  assert.equal(map.addLayer({ id: 'route', type: 'line', source: 'route', paint: { 'line-color': '#e63946', 'line-width': 6 } }), map, 'calls chain on the map');
  assert.ok(map.getLayer('route'));
  map.setPaintProperty('route', 'line-width', 8);
  assert.equal(map.getPaintProperty('route', 'line-width'), 8);
  let clicks = 0;
  const handler = event => { clicks++; assert.equal(event.target, map); };
  map.on('click', handler);
  map.getContainer().dispatch('pointerdown', { pointerId: 2, clientX: 100, clientY: 100 });
  map.getContainer().dispatch('pointerup', { pointerId: 2, clientX: 100, clientY: 100 });
  map.off('click', handler);
  map.getContainer().dispatch('pointerdown', { pointerId: 3, clientX: 100, clientY: 100 });
  map.getContainer().dispatch('pointerup', { pointerId: 3, clientX: 100, clientY: 100 });
  assert.equal(clicks, 1, 'off() removes a handler registered with on()');
  const navigation = new maplibre.NavigationControl();
  map.addControl(navigation, 'top-left');
  assert.ok(map.hasControl(navigation));
  const marker = new maplibre.Marker().setLngLat([11.5, 48.1]).addTo(map);
  assert.ok(marker.getElement().parentNode);
  map.remove();
});

test('addProtocol routes custom URL schemes and transformRequest rewrites requests', async () => {
  const seen = [];
  maplibre.addProtocol('custom', params => {
    seen.push(params.url + ' ' + params.type);
    return Promise.resolve({ data: roadTile() });
  });
  try {
    const custom = style();
    custom.sources = { base: { type: 'vector', tiles: ['custom://tiles/{z}/{x}/{y}'] } };
    custom.layers = custom.layers.slice(0, 2);
    const { map } = createMap({
      style: custom,
      transformRequest(url, kind) { return kind === 'Tile' ? { url: url + '?key=abc' } : undefined; }
    });
    await wait(120);
    assert.ok(seen.some(entry => /^custom:\/\/tiles\/9\/\d+\/\d+\?key=abc arrayBuffer$/.test(entry)), JSON.stringify(seen));
    map.remove();
  } finally {
    maplibre.removeProtocol('custom');
  }
});

test('LngLat and LngLatBounds follow MapLibre', () => {
  const point = maplibre.LngLat.convert({ lng: 190, lat: 10 });
  assert.deepEqual(point.wrap().toArray(), [-170, 10]);
  assert.ok(Math.abs(new maplibre.LngLat(0, 0).distanceTo([0, 1]) - 111195) < 10);
  const bounds = new maplibre.LngLatBounds([10, 40], [12, 42]).extend([13, 39]);
  assert.deepEqual(bounds.toArray(), [[10, 39], [13, 42]]);
  assert.ok(bounds.contains([11, 41]));
  assert.deepEqual(bounds.getCenter().toArray(), [11.5, 40.5]);
  assert.throws(() => new maplibre.LngLat(0, 100), /latitude/);
});

test('a style URL is fetched and its relative source URLs resolve against it', async () => {
  const container = new Node('div', documentNode);
  container.clientWidth = 400;
  container.clientHeight = 300;
  const requests = [];
  const map = new maplibre.Map({
    container, webgl: false, style: 'https://styles.test/v1/style.json',
    fetch(url) {
      requests.push(url);
      if (url === 'https://styles.test/v1/style.json') return response({ version: 8, sources: { base: { type: 'vector', tiles: ['tiles/{z}/{x}/{y}.pbf'] } }, layers: [] });
      return response(roadTile());
    }
  });
  await map.once('load');
  await wait(40);
  assert.ok(requests.some(url => url.startsWith('https://styles.test/v1/tiles/0/')), JSON.stringify(requests));
  map.remove();
});

test('camera helpers, zoom and pitch limits and querySourceFeatures', async () => {
  const { map } = createMap();
  await map.once('load');
  await wait(40);
  map.setMaxZoom(12).setMinZoom(3);
  assert.equal(map.getMaxZoom(), 12);
  map.zoomTo(15, { duration: 0 });
  await wait(20);
  assert.equal(map.getZoom(), 12, 'the zoom is clamped to the new maximum');
  map.setMaxPitch(30);
  map.setPitch(50);
  assert.equal(map.getPitch(), 30);
  map.rotateTo(40, { duration: 0 });
  await wait(20);
  assert.equal(map.getBearing(), 40);
  map.resetNorthPitch({ duration: 0 });
  await wait(20);
  assert.equal(map.getBearing(), 0);
  assert.equal(map.getPitch(), 0);
  const roads = map.querySourceFeatures('base', { sourceLayer: 'roads', filter: ['==', ['get', 'class'], 'primary'] });
  assert.ok(roads.length > 0);
  assert.equal(roads[0].geometry.type, 'LineString');
  assert.equal(roads[0].properties.class, 'primary');
  assert.deepEqual(map.querySourceFeatures('base', { sourceLayer: 'roads', filter: ['==', ['get', 'class'], 'minor'] }), []);
  assert.deepEqual(map.getLayersOrder(), ['background', 'roads', 'extra-roads']);
  map.remove();
});

test('idle waits for a camera transition even if its easing initially holds the same view', { timeout: 3000 }, async t => {
  const { map } = createMap({ style: { version: 8, sources: {}, layers: [] }, zoom: 4 });
  t.after(() => map.remove());
  await map.once('load');
  const settled = map.once('idle');
  map.easeTo({ zoom: 6, duration: 180, essential: true, easing: () => 0 });
  await settled;
  assert.equal(map.isEasing(), false);
  assert.equal(map.getZoom(), 6);
});

test('runtime edits report completed frames and avoid redundant style events', { timeout: 3500 }, async t => {
  const { map } = createMap({ style: { version: 8, sources: {}, layers: [] } });
  t.after(() => map.remove());
  await map.once('idle');
  map.addSource('places', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'dot', source: 'places', type: 'circle' });
  await map.once('idle');
  const events = [];
  for (const type of ['render', 'data', 'styledata', 'sourcedata', 'idle']) {
    map.on(type, event => events.push([type, event.dataType, map.getRenderStats().frames]));
  }
  const before = map.getRenderStats().frames;
  const idle = map.once('idle');
  map.setPaintProperty('dot', 'circle-radius', 12).setPaintProperty('dot', 'circle-radius', 12);
  map.getSource('places').setData({ type: 'Point', coordinates: [0, 0] });
  await idle;
  assert.deepEqual(events.filter(([type]) => type === 'data').map(e => e[1]), ['style', 'source']);
  assert.equal(events.filter(([type]) => type === 'styledata').length, 1);
  assert.equal(events.filter(([type]) => type === 'sourcedata').length, 1);
  assert.ok(events.find(([type]) => type === 'render')[2] > before);
  assert.equal(events.at(-1)[0], 'idle');
  const repaint = map.once('render');
  map.triggerRepaint();
  assert.equal((await repaint).target, map);
});

test('failed style replacements leave the active style editable and able to settle', { timeout: 3500 }, async t => {
  const { map } = createMap({
    style: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background' }] },
    fetch() { throw new Error('network unavailable'); }
  });
  t.after(() => map.remove());
  await map.once('idle');
  for (const [style, expected, color] of [
    [{ version: 7, sources: {}, layers: [] }, /version 8/, '#b22'],
    ['/offline.json', /network unavailable/, '#22b']
  ]) {
    const failed = map.once('error');
    map.setStyle(style);
    assert.equal(map.loaded(), false);
    assert.match((await failed).error.message, expected);
    assert.equal(map.isStyleLoaded(), true);
    const changed = map.once('styledata');
    const idle = map.once('idle');
    map.setPaintProperty('bg', 'background-color', color);
    await changed;
    await idle;
    assert.equal(map.getPaintProperty('bg', 'background-color'), color);
    assert.equal(map.loaded(), true);
  }
});

test('superseding a style or removing the map aborts pending style and TileJSON fetches', { timeout: 3000 }, async t => {
  const signals = [];
  let started;
  const tileJSON = new Promise(resolve => { started = resolve; });
  const { map } = createMap({ style: '/old.json', fetch(url, { signal }) {
    signals.push(signal);
    if (url.endsWith('tiles.json')) started();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  } });
  t.after(() => map.remove());
  const errors = [];
  map.on('error', event => errors.push(event.error));
  map.setStyle({ version: 8, sources: { base: { type: 'vector', url: '/tiles.json' } }, layers: [] });
  assert.equal(signals[0].aborted, true);
  await tileJSON;
  map.remove();
  assert.equal(signals[1].aborted, true);
  await wait(5);
  assert.deepEqual(errors, []);
});
