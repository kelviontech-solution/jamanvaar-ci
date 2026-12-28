// Build and serve the actual terminal on loopback with an empty disposable profile.
import { chromium } from 'playwright';
import { build } from 'vite';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join, extname, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { strict as assert } from 'node:assert';

const app = process.argv[2] ?? 'pos';
assert(['pos','captain','kds','pos-admin','kiosk-user'].includes(app));
const root = resolve('apps', app === 'kiosk-user' ? 'kiosk-system' : 'restaurant-system', app);
const dir = await mkdtemp(join(tmpdir(), 'jv-offline-'));
const policy = (await readFile(join(root, 'nginx.conf'), 'utf8')).match(/Content-Security-Policy "([^"]+)"/)?.[1];
const types = { '.js': 'application/javascript', '.wasm': 'application/wasm', '.json': 'application/json',
  '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const filename = resolve(dir, '.' + (path === '/' ? '/index.html' : path));
  if (!filename.startsWith(dir + sep)) return res.writeHead(404).end();
  try {
    const body = await readFile(filename);
    if (policy && filename.endsWith('.html')) res.setHeader('Content-Security-Policy', policy);
    res.writeHead(200, { 'Content-Type': types[extname(filename)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
let browser;
try {
  process.chdir(root);
  await build({ root, logLevel: 'error', build: { outDir: dir } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await chromium.launch({ channel: process.env.JV_BROWSER,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('page error', e.message.slice(0, 140)));
  page.on('console', msg => {
    if (msg.type() === 'error' && /worker|wasm|policy|database/i.test(msg.text()))
      console.log(msg.text().slice(0, 160));
  });
  const ready = async () => {
    try {
      await page.waitForFunction(() => window.__jamanvaarStorage && document.querySelector('#root')?.innerText.trim().length > 0,
        null, { timeout: 20000 });
    } catch (e) {
      console.log('Startup state', await page.evaluate(() => [!!window.__jamanvaarStorage, document.body.innerText.slice(0, 120)]));
      throw e;
    }
  };
  await page.goto(url);
  await ready();
  await page.evaluate(async () => {
    const storage = window.__jamanvaarStorage;
    storage.setItem('offline_fixture', JSON.stringify([{ id: 'local', note: 'fixture-only' }]));
    await storage.flush();
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20000 });
  await page.context().setOffline(true);
  await page.reload();
  await ready();
  const restored = await page.evaluate(() => window.__jamanvaarStorage.getItem('offline_fixture'));
  assert.equal(JSON.parse(restored)[0].note, 'fixture-only');
  console.log('PASS', app, 'production build, first launch, offline reload and SQLite recovery');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
