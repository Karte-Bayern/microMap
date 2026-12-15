import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { updateSiteSizes } from '../tools/site-sizes.mjs';

test('homepage sizes cover every standalone script and the browser bundle', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const lib = new URL('../lib/', import.meta.url);
  const outputs = [{ name: 'bundle', outputUrl: new URL('../dist/micromap.min.js', import.meta.url) }];
  for (const file of await readdir(lib)) {
    const match = file.match(/^microMap(?:\.(\w+))?\.min\.js$/);
    if (match) outputs.push({ name: match[1] || 'core', outputUrl: new URL(file, lib) });
  }
  const report = {};
  for (const { name, outputUrl } of outputs) {
    assert.ok(html.includes('data-gzip="' + name + '"'), 'Missing size for ' + name);
    report[name] = { gzipped: gzipSync(await readFile(outputUrl), { level: 9 }).length };
  }
  assert.doesNotMatch(html.replace(/data-gzip="[^"]+">\d+\.\d kB/g, ''), /\d kB/);
  assert.match(html, /data-gzip="core geojson field"/);
  assert.match(html, /data-gzip="core vector camera compose ui maplibre"/);
  await updateSiteSizes(report, true, outputs);
});

test('sum bytes before rounding, detect stale files and labels across zlib versions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'site-sizes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'index.html');
  const outputs = ['core', 'vector'].map(name => ({ name, outputUrl: join(dir, name + '.js') }));
  for (const { name, outputUrl } of outputs) await writeFile(outputUrl, name);
  const report = { core: { gzipped: 1049 }, vector: { gzipped: 1101 } };
  await writeFile(file, '<!-- gzip-sizes --><b data-gzip="core">old</b> + <b data-gzip="core vector"></b>');
  await updateSiteSizes(report, false, outputs, { file });
  const page = await readFile(file, 'utf8');
  assert.match(page, /<b data-gzip="core">1\.0 kB<\/b> \+ <b data-gzip="core vector">2\.2 kB<\/b>/);
  await updateSiteSizes(report, true, outputs, { file });
  report.core.gzipped++;
  await assert.rejects(updateSiteSizes(report, true, outputs, { file }), /out of date/);
  const other = { file, zlib: 'another-deflater' };
  await updateSiteSizes(report, true, outputs, other);
  assert.equal(await readFile(file, 'utf8'), page);
  await writeFile(file, page.replace('1.0 kB', '1.3 kB'));
  await assert.rejects(updateSiteSizes(report, true, outputs, other), /out of date/);
  await writeFile(file, page);
  await writeFile(outputs[0].outputUrl, 'Core');
  await assert.rejects(updateSiteSizes(report, true, outputs, other), /out of date/);
  await assert.rejects(updateSiteSizes({}, false, outputs, { file }), /Missing gzip size for core/);
});
