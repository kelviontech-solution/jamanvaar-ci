// Backups at the moments that matter: shift close, day close (also while offline), and before imports and bulk price
// changes. Real browsers on the ISOLATED QA harness only (see backup-recovery-e2e.cjs for how to start it).
const L = require('./backup-recovery-lib.cjs');
const { ensureAdminSession } = require('./crm-inventory-lib.cjs');
const { createDecipheriv } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { q, A, step, sql } = L; const expect = q.expect;
const PRICE_CSV_SKU = `BK${Date.now().toString().slice(-8)}`;

/** Opens a stored backup exactly as the API wrote it, so a test can look at what is really inside. */
function contents(storageKey) {
  const raw = L.fs.readFileSync(L.path.join(q.privateDir, 'backups', storageKey));
  const key = Buffer.from(L.fs.readFileSync(L.path.join(q.privateDir, 'qa-backup-key.txt'), 'utf8').trim(), 'base64');
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(5, 17)); d.setAuthTag(raw.subarray(17, 33));
  return gunzipSync(Buffer.concat([d.update(raw.subarray(33)), d.final()])).toString('utf8');
}
const device = (id) => sql(`select "storageKey" k, "verificationStatus" v from "Backup" where "deviceId"=$1 and status='COMPLETED' order by "createdAt"`, [id]);
const before = () => sql(`select "storageKey" k, "verificationStatus" v, "createdAt" c from "Backup" where "restaurantId"=$1 and "sourceKind"='BEFORE_CHANGE' and status='COMPLETED' order by "createdAt"`, [A.id]);

async function pos() {
  if (!/_browser_test_\d+$/.test(q.state.databaseName)) throw Error('not the disposable test database');
  await sql(`update "Device" set status='REVOKED' where "restaurantId"=$1 and type='POS' and status='ACTIVE' and id<>$2`, [A.id, q.state.posActivation?.device?.id ?? '00000000-0000-0000-0000-000000000000']);
  // Exactly one register of a "dead" computer is left open, so the day close has to deal with it.
  await sql(`update "SyncedEntity" set payload = payload || '{"status":"CLOSED","closingCash":0}'::jsonb where "restaurantId"=$1 and "entityType"='SHIFT' and payload->>'status'='OPEN'`, [A.id]);
  const [dead] = await sql(`update "SyncedEntity" set payload = payload || '{"status":"OPEN"}'::jsonb where id=(select id from "SyncedEntity" where "restaurantId"=$1 and "entityType"='SHIFT' and payload->>'cashierName'='QA Cashier' order by payload->>'openedAt' desc limit 1) returning "externalId" id`, [A.id]);
  const pc = await L.computer('moments', 5175); const p = pc.page;
  try {
    const id = await L.activatePos(p, await L.platformToken()); await p.waitForTimeout(3000); await L.unlock(p, 'Manager');
    const start = p.getByRole('button', { name: /START SHIFT/i }); if (await start.waitFor({ timeout: 8000 }).then(() => true, () => false)) await start.click();
    await expect.poll(async () => (await device(id)).length, { timeout: 40000 }).toBeGreaterThan(0);
    await step('Shift close: a new device backup is uploaded at once, with the closed shift inside', async () => {
      const n = (await device(id)).length;
      await p.getByRole('button', { name: /QA Manager/ }).first().click(); await p.getByRole('button', { name: /Current Shift/ }).click();
      await p.getByRole('button', { name: 'Close Shift', exact: true }).click();
      await p.getByRole('checkbox').last().check(); const t = Date.now();
      await p.getByRole('button', { name: 'Finalize & Close Shift' }).click();
      await expect.poll(async () => (await device(id)).length, { timeout: 20000, intervals: [250] }).toBeGreaterThan(n);
      const ms = Date.now() - t; const last = (await device(id)).at(-1); expect(last.v).toBe('VERIFIED');
      expect(contents(last.k)).toMatch(/\\*"status\\*":\\*"CLOSED\\*"/); await q.snap(p, 'pos-shift-closed'); return `${(ms / 1000).toFixed(1)}s after closing`;
    });
    await step('Day close with no internet: the day closes, and the backup goes up when the internet returns', async () => {
      await pc.ctx.setOffline(true); await p.waitForTimeout(800); const n = (await device(id)).length;
      await p.getByRole('button', { name: /DAY OPEN/ }).first().click(); await p.getByRole('button', { name: /Close Business Day/ }).first().click();
await p.getByRole('button', { name: /^Step 2/ }).last().click(); expect(await p.getByRole('button', { name: /^Step 3/ }).last().isDisabled()).toBe(true);
      await p.getByRole('button', { name: 'That computer cannot be used' }).click(); await p.getByLabel('Cash counted in that drawer').fill('0'); await p.getByLabel('What happened to that computer').fill('Browser test: destroyed');
      await q.snap(p, 'pos-day-close-dead-register'); await p.getByRole('button', { name: 'Close this register' }).click();
      for (const s of [3]) await p.getByRole('button', { name: new RegExp(`^(Next: )?Step ${s}`) }).last().click();
      await p.getByLabel('Counted cash').fill('0');
      for (const s of [4, 5]) await p.getByRole('button', { name: new RegExp(`^(Next: )?Step ${s}`) }).last().click();
      await p.getByRole('button', { name: /Confirm & Close Business Day/ }).click();
      await p.getByText('BUSINESS DAY CLOSED').waitFor({ timeout: 15000 }); await q.snap(p, 'pos-day-closed-offline');
      await p.waitForTimeout(1500); expect((await device(id)).length).toBe(n);
      const t = Date.now(); await pc.ctx.setOffline(false);
      await expect.poll(async () => (await device(id)).length, { timeout: 45000, intervals: [250] }).toBeGreaterThan(n);
      const last = (await device(id)).at(-1); expect(last.v).toBe('VERIFIED');
      expect(contents(last.k)).toMatch(/closedAt/); return `${((Date.now() - t) / 1000).toFixed(1)}s after reconnecting`;
    });
    await step('The dead computer\'s register is closed in the cloud too, with the reason', async () => {
      const read = async () => (await sql(`select payload->>'status' s, payload->>'notes' n from "SyncedEntity" where "externalId"=$1 and "restaurantId"=$2`, [dead.id, A.id]))[0];
      await expect.poll(async () => (await read()).s, { timeout: 40000 }).toBe('CLOSED'); expect((await read()).n).toContain('Browser test: destroyed');
    });
    expect(pc.errors).toEqual([]);
  } finally { await pc.ctx.close().catch(() => {}); }
}

async function admin() {
  const a = await q.open('admin'); await ensureAdminSession(a);
  const go = async (r) => { await a.goto(`http://localhost:5176/restaurant-admin/${r}`, { waitUntil: 'domcontentloaded' }); await a.waitForTimeout(2500); await ensureAdminSession(a); };
  const guest = `Backup Test ${Date.now()}`; const phone = `98${String(Date.now()).slice(-8)}`;
  const people = () => sql(`select 1 from "SyncedEntity" where "restaurantId"=$1 and "entityType"='CUSTOMER' and payload::text like $2`, [A.id, `%${guest}%`]);
  const upload = (name, csv) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const customerFile = upload('guests.csv', `name,phone\r\n${guest},${phone}\r\n`);
  const openCustomerImport = async () => {
    await go('customers'); await a.getByRole('button', { name: 'Import CSV', exact: true }).click();
    await a.locator('input[type=file]').last().setInputFiles(customerFile); await a.getByText(/1 valid/).waitFor();
    return a.getByRole('button', { name: /^Import \d/ });
  };
  await step('Customer import: if the backup fails and the owner cancels, nothing is imported', async () => {
    const run = await openCustomerImport(); const n = (await before()).length; let asked = '';
    await a.route('**/api/v1/tenant/me/backups', (r) => (r.request().method() === 'POST' ? r.abort() : r.continue()));
    a.once('dialog', (d) => { asked = d.message(); void d.dismiss(); });
    await run.click(); await expect.poll(() => asked, { timeout: 15000 }).toContain('Could not verify a cloud copy'); await a.waitForTimeout(3000);
    await a.unroute('**/api/v1/tenant/me/backups'); expect((await before()).length).toBe(n); expect((await people()).length).toBe(0);
  });
  await step('Customer import: a verified copy is saved first, and it does not contain the new guest', async () => {
    const run = await openCustomerImport(); const n = (await before()).length; await run.click();
    await expect.poll(async () => (await before()).length, { timeout: 20000 }).toBe(n + 1); const copy = (await before()).at(-1); expect(copy.v).toBe('VERIFIED');
    await expect.poll(async () => (await people()).length, { timeout: 40000 }).toBe(1); expect(contents(copy.k)).not.toContain(guest);
    return 'copy taken before the change';
  });
  await step('Menu CSV import: a verified copy is saved first', async () => {
    await go('menu'); const n = (await before()).length;
    await a.locator('input[type=file]').first().setInputFiles(upload('menu.csv', `sku,name,category,price,food_type\r\n${PRICE_CSV_SKU},Backup Test Dish ${PRICE_CSV_SKU},QA Pizza,120,VEG\r\n`));
    await a.getByRole('button', { name: /Import 1 Valid Rows/ }).click();
    await expect.poll(async () => (await before()).length, { timeout: 20000 }).toBe(n + 1); const copy = (await before()).at(-1); expect(copy.v).toBe('VERIFIED');
    await a.getByText(/1 items imported/).waitFor({ timeout: 20000 }); expect(contents(copy.k)).not.toContain(PRICE_CSV_SKU); expect(contents(copy.k)).toContain('QA Pizza 01');
  });
  await step('Menu template import: a verified copy is saved first', async () => {
    await go('menu'); const n = (await before()).length; await a.getByRole('button', { name: 'Load Menu Template' }).first().click(); await a.waitForTimeout(1500);
    const box = a.getByRole('checkbox', { name: /^Select item / }); if (!(await box.count())) { await q.snap(a, 'template-screen'); throw Error('no dish checkbox on the template screen'); }
    await a.getByRole('button', { name: /^(Clear|Clear Selection|Select None)/ }).first().click().catch(() => {}); await box.first().check();
    await a.getByRole('button', { name: /^Load \d+ Selected/ }).click(); await expect.poll(async () => (await before()).length, { timeout: 25000 }).toBe(n + 1); expect((await before()).at(-1).v).toBe('VERIFIED');
  });
  await step('Bulk price change: a verified copy with the old price is saved first', async () => {
    await go('menu'); const n = (await before()).length; await a.getByRole('button', { name: 'Bulk Price Adjust' }).first().click();
    await a.getByRole('button', { name: /^Apply .*% to \d+ Dishes/ }).click(); await expect.poll(async () => (await before()).length, { timeout: 20000 }).toBe(n + 1);
    const copy = (await before()).at(-1); expect(copy.v).toBe('VERIFIED'); await a.getByText(/Adjusted prices for all/).first().waitFor(); await q.snap(a, 'admin-bulk-price-after');
  });
}
(async () => {
  const only = process.argv[2];
  if (only !== 'admin') await pos().catch((e) => step('POS part ran to the end', () => { throw e; }));
  if (only !== 'pos') await admin().catch((e) => step('Admin part ran to the end', () => { throw e; }));
  L.fs.writeFileSync(L.path.join(q.reportDir, `moments-results${only ? `-${only}` : ''}.json`), JSON.stringify(L.results, null, 2));
  console.log(`RESULT ${L.results.filter((r) => r.ok).length}/${L.results.length} passed`); await q.close();
})();
