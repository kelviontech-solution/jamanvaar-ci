// Run from the repository root. Uses a disposable browser profile and fixture data only.
import { chromium } from 'playwright';
import { build } from 'vite';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'jv-opfs-'));
let browser;
try {
  await build({ configFile: false, publicDir: false, logLevel: 'error',
    build: { outDir: dir, target: 'esnext', rollupOptions: {
      input: resolve('packages/database/src/durable/sqlite_worker.ts'), output: { entryFileNames: 'worker.js' }
    } }
  });
  const allowed = [...await readdir(dir, { recursive: true })].map(f => f.replaceAll(String.fromCharCode(92), '/'));
  browser = await chromium.launch(process.env.JV_BROWSER ? { channel: process.env.JV_BROWSER } : {});
  const page = await browser.newPage();
  await page.route('**/*', async route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (!file) return route.fulfill({ contentType: 'text/html', body: '<title>Storage fixture</title>' });
    if (!allowed.includes(file)) return route.abort();
    await route.fulfill({ contentType: file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript', body: await readFile(join(dir, file)) });
  });
  await page.goto('http://localhost/');
  const run = (name, action, snapshot) => page.evaluate(async ({ name, action, snapshot }) => {
    const worker = new Worker('/worker.js', { type: 'module' });
    let id = 0;
    const call = msg => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Worker timeout')), 15000);
      worker.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data.ok) resolve(data);
        else reject(new Error(data.error));
      };
      worker.onerror = e => reject(new Error(e.message));
      worker.postMessage({ id: ++id, ...msg });
    });
    try {
      const opened = await call({ type: 'open', name });
      if (action === 'save') {
        await call({ type: 'write', ops: [{ op: 'set', key: 'orders', value: JSON.stringify([{ id: 'one', note: 'fixture-sale' }]) }] });
      }
      if (action === 'restore') await call({ type: 'recovery-restore', snapshot, expectedScope: 'fixture' });
      const result = await call({ type: 'recovery-export', scope: 'fixture' });
      await call({ type: 'close' });
      return { snapshot: result.snapshot, values: opened.data };
    } finally { worker.terminate(); }
  }, { name, action, snapshot });
  const saved = await run('terminal', 'save');
  await page.reload();
  assert.deepEqual((await run('terminal', 'read')).values, saved.snapshot.values);
  assert.deepEqual((await run('replacement', 'restore', saved.snapshot)).snapshot, saved.snapshot);
  assert.equal(await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('.jv-terminal');
    let size = 0;
    async function scan(directory) {
      for await (const h of directory.values()) {
        if (h.kind === 'directory') { if (!(await scan(h))) return false; }
        else {
          const file = await h.getFile();
          size += file.size;
          if ((await file.text()).includes('fixture-sale')) return false;
        }
      }
      return true;
    }
    return (await scan(dir)) && size > 0;
  }), true);
  console.log('PASS: actual SQLite worker, OPFS payload privacy, restart and replacement restore');
} finally {
  await browser?.close();
  await rm(dir, { recursive: true, force: true });
}
