import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const page = new URL('../index.html', import.meta.url);

// Each data-gzip lists the build names of separately downloaded scripts.
// Add their byte counts before rounding to the nearest decimal kB.
export async function updateSiteSizes(report, checkOnly, outputs, { file = page, zlib = process.versions.zlib } = {}) {
  const html = await readFile(file, 'utf8');
  const stamp = /<!-- gzip-sizes(?: (\S+) [0-9a-f]{64})? -->/;
  const previous = html.match(stamp);
  if (!previous) throw new Error('Missing gzip-sizes marker in index.html');

  // Node distributions can ship different deflaters. When checking a page
  // built with another zlib, verify its published values against the same
  // script bytes, without requiring identical local compression results.
  const version = checkOnly && previous[1] || zlib;
  const digest = createHash('sha256').update(version);
  const used = new Set();
  const content = html.replace(/(\bdata-gzip="([^"]*)"[^>]*>)([^<]*)/g, (_, tag, list, current) => {
    const names = list.trim().split(/\s+/);
    if (new Set(names).size !== names.length) throw new Error('Duplicate gzip input in ' + list);
    let bytes = 0;
    for (const name of names) {
      const size = report[name]?.gzipped;
      if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Missing gzip size for ' + name);
      used.add(name);
      bytes += size;
    }
    const size = version === zlib ? (Math.round(bytes / 100) / 10).toFixed(1) + ' kB' : current;
    digest.update(JSON.stringify([names, size]));
    return tag + size;
  });
  if (!used.size) throw new Error('Missing data-gzip attributes in index.html');
  const files = new Map(outputs.map(item => [item.name, item.outputUrl]));
  for (const name of used) {
    const data = await readFile(files.get(name));
    digest.update(JSON.stringify([name, data.length])).update(data);
  }
  const updated = content.replace(stamp, '<!-- gzip-sizes ' + version + ' ' + digest.digest('hex') + ' -->');
  if (updated === html) return;
  if (checkOnly) throw new Error('index.html sizes are out of date. Run npm run build.');
  await writeFile(file, updated);
}
