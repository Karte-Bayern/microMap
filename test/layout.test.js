const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('all 71 pre-0.4 entry points keep their script paths and loading modes', () => {
  const entries = require('../package.json').exports;
  const addons = ['vector', 'geojson', 'field', 'inspect', 'formats', 'sources', 'measure',
    'export', 'pmtiles', 'mmt', 'mlt', 'heatmap', 'graticule', 'scenario', 'network', 'camera',
    'compose', 'raster', 'webgl', 'maplibre', 'ui'];
  // Some browser loaders use the path from package.json as a URL.
  function verify(key, target, conditional) {
    assert.equal(conditional ? entries[key].default : entries[key], target, key);
  }
  verify('.', './lib/microMap.js', true);
  for (const name of ['', ...addons]) {
    const stem = 'microMap' + (name ? '.' + name : '');
    const typed = name === 'formats' || name === 'sources';
    if (name) verify('./' + name, './lib/' + stem + '.js', typed || name === 'maplibre');
    for (const suffix of ['.js', '.min.js']) verify('./' + stem + suffix, './lib/' + stem + suffix, typed);
  }
  verify('./styles/karte-bayern-blue', './styles/karte-bayern-blue.js');
  for (const path of ['./package.json', './dist/micromap.mjs', './dist/micromap.min.js']) verify(path, path);
  assert.equal(entries['./bundle'].import, './dist/micromap.mjs');
  assert.equal(entries['./bundle'].require, './dist/micromap.cjs');
  assert.equal(entries['./bundle'].default, './dist/micromap.min.js');
});

test('package exports and browser script references resolve after relocation', () => {
  const packageJson = require('../package.json');
  // Targets are paths or condition objects ({ types, import, default }).
  const targets = value => typeof value === 'string' ? [value] : Object.values(value).flatMap(targets);
  for (const target of Object.values(packageJson.exports).flatMap(targets)) {
    assert.ok(fs.existsSync(path.join(root, target)), `missing package export ${target}`);
  }
  const pages = [
    path.join(root, 'index.html'),
    ...['demo', 'test', 'bench'].flatMap((directory) =>
      fs.readdirSync(path.join(root, directory))
        .filter((file) => file.endsWith('.html'))
        .map((file) => path.join(root, directory, file))
    )
  ];
  for (const page of pages) {
    const html = fs.readFileSync(page, 'utf8');
    for (const match of html.matchAll(/<script\s+src="([^"?#]+)(?:[?#][^"]*)?"/g)) {
      const src = match[1];
      if (/^(?:https?:)?\/\//.test(src) || src.startsWith('/') || src.includes("'")) continue;
      assert.ok(fs.existsSync(path.resolve(path.dirname(page), src)), `${page}: missing ${src}`);
    }
  }
});
