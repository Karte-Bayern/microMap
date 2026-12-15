import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Test an installed tarball so missing files cannot be supplied by the checkout.
const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
assert.equal(lock.name, pkg.name, 'Lockfile package name differs');
assert.equal(lock.version, pkg.version, 'Lockfile version differs');
assert.equal(lock.packages[''].name, pkg.name, 'Lockfile root package name differs');
assert.equal(lock.packages[''].version, pkg.version, 'Lockfile root version differs');
const temporary = await mkdtemp(join(tmpdir(), 'micromap-package-'));
function npm(args, cwd = root) {
  return execFileSync('npm', args, {
    cwd, encoding: 'utf8',
    env: { ...process.env, npm_config_cache: join(temporary, 'cache') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
}
try {
  // Ignore lifecycle hooks here: this check also runs from prepublishOnly.
  const [packed] = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', temporary]));
  const files = new Set(packed.files.map(file => file.path));
  for (const entry of pkg.files) {
    assert.ok([...files].some(file => file === entry || file.startsWith(entry + '/')),
      `Missing declared package content: ${entry}`);
  }
  for (const file of files) {
    assert.ok(file === 'package.json' || pkg.files.some(entry => file === entry || file.startsWith(entry + '/')),
      `Unexpected package file: ${file}`);
    assert.ok(!/(?:^|\/)(?:\.DS_Store|\.npmrc|\.env[^/]*|node_modules)(?:\/|$)/.test(file),
      `Local configuration in package: ${file}`);
  }
  // Export targets are paths or condition objects ({ types, import, default }).
  const targets = value => typeof value === 'string' ? [value] : Object.values(value).flatMap(targets);
  for (const target of [pkg.main, pkg.browser, pkg.unpkg, pkg.jsdelivr, pkg.types, ...Object.values(pkg.exports).flatMap(targets)]) {
    assert.ok(target === './package.json' || files.has(target.replace(/^\.\//, '')), `Missing entry: ${target}`);
  }
  for (const file of ['README.md', 'LICENSE']) assert.ok(files.has(file), `Missing ${file}`);
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0, 'Unexpected runtime dependencies');

  await writeFile(join(temporary, 'package.json'), '{"private":true}\n');
  npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false',
    join(temporary, packed.filename)], temporary);
  const assertions = Object.keys(pkg.exports).filter(subpath => subpath !== './vector-tools').map(subpath => {
    const name = pkg.name + (subpath === '.' ? '' : subpath.slice(1));
    return `assert.ok(require(${JSON.stringify(name)}), ${JSON.stringify(name)});`;
  }).join('\n');
  const bundleName = pkg.name + '/bundle';
  const bundleCheck = `const bundle = require(${JSON.stringify(bundleName)});
if (typeof bundle !== 'function' || typeof bundle.Map !== 'function' || typeof bundle.getVersion !== 'function' ||
    bundle.default !== bundle || Object.keys(bundle).includes('default')) throw new Error('CommonJS bundle exports');`;
  execFileSync(process.execPath, ['-e', `const assert = require('node:assert/strict');\n${assertions}`], {
    cwd: temporary, stdio: 'pipe'
  });
  execFileSync(process.execPath, ['-e', bundleCheck], { cwd: temporary, stdio: 'pipe' });

  // The all-in-one ES module offers MapLibre's named exports.
  await writeFile(join(temporary, 'bundle-smoke.mjs'), `globalThis.document = undefined;
import { Map, Marker, LngLat, getVersion } from ${JSON.stringify(pkg.name + '/bundle')};
if (typeof Map !== 'function' || typeof Marker !== 'function' || new LngLat(1, 2).lat !== 2 || !getVersion()) throw new Error('bundle exports');`);
  execFileSync(process.execPath, ['bundle-smoke.mjs'], { cwd: temporary, stdio: 'pipe' });
  // The ESM-only helpers must be usable without constructing a map, and
  // importing only the decoder must discard the style and rendering code.
  const utilities = JSON.stringify(pkg.name + '/vector-tools');
  await writeFile(join(temporary, 'utilities.mjs'), `import { decodeMVT, evaluateExpression, basicStyle } from ${utilities};
if (decodeMVT(new Uint8Array()).layers.length || !basicStyle().length ||
    evaluateExpression(['get', 'name'], { properties: { name: 'Isar' } }) !== 'Isar')
  throw new Error('vector-tools exports');`);
  execFileSync(process.execPath, ['utilities.mjs'], { cwd: temporary });
  const decoder = await build({ absWorkingDir: temporary, write: false, metafile: true, minify: true,
    stdin: { contents: `export { decodeMVT } from ${utilities}`, resolveDir: temporary },
    bundle: true, platform: 'browser', format: 'esm', target: 'es2018', logLevel: 'silent' });
  const inputs = Object.values(decoder.metafile.outputs)[0].inputs;
  assert.ok(Object.keys(inputs).some(file => file.endsWith('/decoder.mjs')), 'decoder missing from bundle');
  for (const [file, info] of Object.entries(inputs)) {
    if (info.bytesInOutput && file !== '<stdin>') assert.match(file, /\/(decoder|util|tools)\.mjs$/, 'unexpected decoder dependency');
  }
  // Check both NodeNext resolution modes on an actual installed package.
  // Relative paths into the checkout could otherwise mask missing types.
  await writeFile(join(temporary, 'modules.cts'), await readFile(join(root, 'types-check/modules.ts')));
  await writeFile(join(temporary, 'imports.mts'), `import core, { Map, Marker, vector } from ${JSON.stringify(bundleName)};
import { decodeMVT, evaluateExpression, basicStyle } from ${utilities};
const base = core('map', { tiles: false });
const map = new Map({ container: 'map', adaptiveQuality: true });
new Marker().setLngLat(map.getCenter()).addTo(map);
vector(base, { tiles: false, style: basicStyle() });
const count: number = decodeMVT(new Uint8Array(0)).layers.length;
evaluateExpression(['zoom'], { zoom: count });`);
  // Verify declarations for the legacy file imports (including .min.js)
  // against the same installed package as the short module subpaths.
  const modules = Object.keys(pkg.exports).filter(key => key !== './package.json' && key !== './dist/micromap.min.js');
  const specifier = key => JSON.stringify(pkg.name + key.slice(1));
  await writeFile(join(temporary, 'legacy.mts'), modules.map((key, i) =>
    'import * as module' + i + ' from ' + specifier(key) + ';').join('\n'));
  await writeFile(join(temporary, 'legacy.cts'), modules
    .filter(key => key !== './vector-tools' && !key.endsWith('.mjs'))
    .map((key, i) => 'import module' + i + ' = require(' + specifier(key) + ');').join('\n'));
  const config = JSON.parse(await readFile(join(root, 'types/tsconfig.json'), 'utf8'));
  config.files = ['modules.cts', 'imports.mts', 'legacy.mts', 'legacy.cts'];
  await writeFile(join(temporary, 'tsconfig.json'), JSON.stringify(config));
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'],
    { cwd: temporary, stdio: 'inherit' });
  const entry = `import microMap from ${JSON.stringify(pkg.name)};
import vector from ${JSON.stringify(pkg.name + '/vector')};
import geojson from ${JSON.stringify(pkg.name + '/geojson')};
import formats from ${JSON.stringify(pkg.name + '/formats')};
import sources from ${JSON.stringify(pkg.name + '/sources')};
import ui from ${JSON.stringify(pkg.name + '/ui')};
import style from ${JSON.stringify(pkg.name + '/styles/karte-bayern-blue')};
if (typeof microMap !== 'function' || microMap.vector !== vector || microMap.geojson !== geojson || microMap.ui !== ui)
  throw new Error('Add-ons must share the imported core');
if (!Array.isArray(style().layers)) throw new Error('Style export is unusable');`;
  const formatSmoke = `
const imported = formats.parse('{"type":"Point","coordinates":[12,48]}');
if (imported.type !== 'FeatureCollection' || imported.features.length !== 1)
  throw new Error('Format conversion export is unusable');
if (!sources.bayernRaster().tiles[0].includes('/smerc/') || sources.osm().tileSize !== 256)
  throw new Error('Source preset exports are unusable');`;
  await writeFile(join(temporary, 'smoke.mjs'), entry + formatSmoke);
  // Native ESM interop and the browser resolver must agree on one core instance.
  execFileSync(process.execPath, ['smoke.mjs'], { cwd: temporary, stdio: 'pipe' });
  const bundle = join(temporary, 'browser-smoke.cjs');
  await build({ absWorkingDir: temporary, entryPoints: ['smoke.mjs'], outfile: bundle,
    bundle: true, platform: 'browser', format: 'cjs', target: 'es2018', logLevel: 'silent' });
  execFileSync(process.execPath, [bundle], { cwd: temporary, stdio: 'pipe' });
  console.log(`${pkg.name}@${pkg.version}: ${files.size} files, ${packed.size} bytes packed; install, exports, types and browser bundle passed. Standalone decoder: ${decoder.outputFiles[0].contents.length} bytes.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
