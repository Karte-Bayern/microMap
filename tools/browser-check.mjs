import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import pkg from '../package.json' with { type: 'json' };

// Each page finishes by setting its title to PASS or FAIL. Its #result
// contains human-readable diagnostics, including any failed assertions.
const benchmark = 'bench/geojson-pan.html';
const compatibility = 'test/compatibility-browser.html';
const pages = [
  'test/browser.html',
  'test/vector-browser.html',
  'test/consumer-browser.html',
  'test/consumer-browser.html?min=1',
  'test/terrain-browser.html',
  'test/terrain-browser.html?min=1',
  'test/heatmap-browser.html',
  'test/heatmap-browser.html?min=1',
  'test/offline-browser.html',
  'test/offline-browser.html?min=1',
  'test/offline-map-browser.html',
  'test/offline-map-browser.html?min=1',
  'test/worker-browser.html',
  'test/worker-browser.html?min=1',
  compatibility,
  benchmark
];
const origin = 'http://localhost';
const output = new URL('../browser-results/', import.meta.url);
const channel = !process.env.CI && !existsSync(chromium.executablePath()) ? 'chrome' : 'chromium';
const report = {
  schemaVersion: 1, version: pkg.version, commit: process.env.GITHUB_SHA,
  node: process.version, platform: process.platform, arch: process.arch, channel,
  viewport: { width: 1280, height: 900 }, checks: []
};

async function check(browser, path) {
  const deviceScaleFactor = /^test\/(consumer|worker)-browser/.test(path) ? 2 : 1;
  const page = await browser.newPage({ viewport: report.viewport, deviceScaleFactor, serviceWorkers: 'block' });
  const errors = [];
  const result = { path, deviceScaleFactor, errors };
  page.on('pageerror', error => errors.push(error.stack || error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  // Fulfil requests from the checkout directly, without opening a listening
  // port. No fallback to a remote tile server or to a running localhost app.
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
    if (url.origin === origin && /^\/(?:test|bench|lib|styles|dist)\/[\w.-]+\.(?:html|m?js|json|svg|png)$/.test(url.pathname)) {
      const file = new URL('..' + url.pathname, import.meta.url);
      if (existsSync(file)) return route.fulfill({ path: fileURLToPath(file) });
    }
    errors.push('Unexpected or missing resource ' + url.href);
    await route.abort();
  });
  try {
    await page.goto(origin + '/' + path);
    await page.waitForFunction(() => /^(PASS|FAIL)\b/.test(document.title), null, { timeout: 60000 });
    const text = await page.locator('#result').innerText({ timeout: 2000 });
    if (path === compatibility) {
      const doc = await readFile(new URL('../docs/compatibility.md', import.meta.url), 'utf8');
      const table = doc.split('## Tested application behaviour')[1].split('\n## ')[0];
      const names = new Set(table.split('\n').filter(line => line.startsWith('| ')).slice(2)
        .map(row => row.split('|').at(-2).trim()));
      report.compatibility = text.split('\n').map(line => ({
        name: line.slice(5).split(' — ')[0], ok: line.startsWith('PASS ')
      }));
      for (const { name } of report.compatibility) {
        if (!names.delete(name)) errors.push('Undocumented or duplicate compatibility check: ' + name);
      }
      if (names.size) errors.push('Missing compatibility checks: ' + [...names].join(', '));
    }
    if (!/^PASS\b/.test(await page.title()) || /^FAIL\b/m.test(text)) errors.push(text);
    if (path === benchmark && !errors.length) {
      report.benchmark = JSON.parse(text);
      if (!report.benchmark.scenarios?.length) errors.push('Missing benchmark results');
    } else if (!errors.length) {
      result.assertions = (text.match(/^PASS\b/gm) || []).length;
      if (!result.assertions) errors.push('No successful checks in #result');
    }
  } catch (error) {
    errors.push(error.message);
  } finally {
    await page.close();
  }
  result.ok = !errors.length;
  console.log(result.ok ? 'PASS' : 'FAIL', path, ...errors);
  return result;
}

await mkdir(output, { recursive: true });
let browser;
try {
  browser = await chromium.launch({ channel });
  report.browser = browser.version();
  for (const path of pages) report.checks.push(await check(browser, path));
  if (report.checks.some(check => !check.ok)) process.exitCode = 1;
} catch (error) {
  report.error = error.message;
  throw error;
} finally {
  await browser?.close();
  await writeFile(new URL('report.json', output), JSON.stringify(report, null, 2) + '\n');
  console.log('Report saved to browser-results/report.json');
}
