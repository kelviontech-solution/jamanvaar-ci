// POS backup and "the counter PC died" recovery, in real browsers on the ISOLATED QA harness only:
//   BACKUP_ENCRYPTION_KEY_B64=<32 random bytes> JAMANVAAR_QA_BACKUP_SCHEDULE=daily node tooling/qa/browser-audit-runtime.cjs
// Each computer() is a separate browser profile, so PC1 and PC2 share nothing except the cloud.
const L = require('./backup-recovery-lib.cjs');
const { q, A, step, call, sql, expect = q.expect } = L;
const deviceBackups = (id) => sql('select id, "createdAt", "sourceKind", "verificationStatus" v, encrypted, "storageKey" k from "Backup" where "deviceId"=$1 and status=\'COMPLETED\' order by "createdAt"', [id]);
const orders = (id) => sql(`select "externalOrderId" id, coalesce(meta->>'orderNumber', meta->>'tokenNumber') n, "totalAmount"::text total from "SyncedOrder" where "restaurantId"=$1 and "deviceId"=$2 order by "createdAt"`, [A.id, id]);
async function sale(p) {
  await p.getByRole('button', { name: /New Order/ }).first().click();
  await p.getByRole('button', { name: 'Quick Takeaway' }).click();
  const fresh = p.getByRole('button', { name: 'Discard & start new' }); // asked when the last order is still on screen
  if (await fresh.waitFor({ timeout: 1500 }).then(() => true, () => false)) await fresh.click();
  await p.getByText('QA Pizza 01').first().click();
  await p.getByRole('button', { name: 'SEND KOT', exact: true }).click();
  await p.waitForTimeout(1500);
}
async function badge(p) { // the backup status line in the account menu
  await p.getByRole('button', { name: /QA Cashier/ }).first().click();
  await p.waitForTimeout(400);
  const text = await p.getByText(/Backups verified|Offline - backup pending|Restaurant backup due|Monthly archive due|Changes waiting to sync|Uploading device copy|Backup needs attention|Saved - verification pending|Checking cloud/).first().innerText().catch(() => '(not shown)');
  return text;
}
const closeMenu = async (p) => { await p.keyboard.press('Escape'); await p.mouse.click(700, 940); await p.waitForTimeout(300); };

(async () => {
  const token = await L.platformToken();
  // Every run adds two POS devices and the plan allows 20: release the ones earlier runs left (disposable database only).
  if (!/_browser_test_\d+$/.test(q.state.databaseName)) throw Error('not the disposable test database');
  await sql(`update "Device" set status='REVOKED' where "restaurantId"=$1 and type='POS' and status='ACTIVE' and id<>$2`, [A.id, q.state.posActivation?.device?.id ?? '00000000-0000-0000-0000-000000000000']);
  const jobs = await call('POST', '/platform/jobs/run', token, {});
  const pc1 = await L.computer('pos1', 5175); let p = pc1.page; let dev1; let synced = [];
  try {
    await step('POS: a new counter PC activates and backs itself up without anyone asking', async () => {
      dev1 = await L.activatePos(p, token);
      await expect.poll(async () => (await deviceBackups(dev1)).length, { timeout: 40000 }).toBeGreaterThan(0);
      const [b] = await deviceBackups(dev1);
      expect([b.sourceKind, b.v, b.encrypted]).toEqual(['DEVICE_SQLITE', 'VERIFIED', true]);
      return 'complete SQLite copy, encrypted, verified';
    });
    if (!dev1) throw Error('PC1 was not activated, so nothing after it means anything');
    await p.waitForTimeout(3000); await L.unlock(p);
    const start = p.getByRole('button', { name: /START SHIFT/i });
    if (await start.waitFor({ timeout: 8000 }).then(() => true, () => false)) await start.click();
    await p.waitForTimeout(1000);
    await step('POS: status is visible to the cashier', async () => { const t = await badge(p); await q.snap(p, 'pos-backup-status'); await closeMenu(p); expect(t).not.toBe('(not shown)'); return `shows "${t}"`; });
    await step('POS: two sales reach the cloud', async () => { await sale(p); await sale(p); await expect.poll(async () => (await orders(dev1)).length, { timeout: 25000 }).toBe(2); });
    await step('Super Admin asks this POS for a backup and gets a fresh one', async () => {
      const before = (await deviceBackups(dev1)).length;
      expect((await call('POST', `/platform/backups/devices/${dev1}/request`, token, {})).status).toBeLessThan(300);
      const t = Date.now();
      await expect.poll(async () => (await deviceBackups(dev1)).length, { timeout: 80000, intervals: [1500] }).toBeGreaterThan(before);
      const [d] = await sql('select "backupRequestedAt" r from "Device" where id=$1', [dev1]); expect(d.r).toBeNull();
      return `after ${Math.round((Date.now() - t) / 1000)}s`;
    });
    await step('POS: internet drops, a sale is still made, and the status says so', async () => {
      await pc1.ctx.setOffline(true); await p.waitForTimeout(1500); await sale(p);
      const t = await badge(p); await q.snap(p, 'pos-backup-offline'); await closeMenu(p);
      expect(t).toBe('Offline - backup pending'); expect((await orders(dev1)).length).toBe(2);
    });
    await step('POS: when the internet returns, the sale and a new backup go up on their own', async () => {
      const before = (await deviceBackups(dev1)).length; const t = Date.now();
      await pc1.ctx.setOffline(false);
      await expect.poll(async () => (await orders(dev1)).length, { timeout: 45000 }).toBe(3);
      await expect.poll(async () => (await deviceBackups(dev1)).length, { timeout: 45000 }).toBeGreaterThan(before);
      return `after ${Math.round((Date.now() - t) / 1000)}s`;
    });
    synced = await orders(dev1);
    await step('POS: internet drops again, one more sale is made, then the computer is destroyed', async () => {
      await pc1.ctx.setOffline(true); await p.waitForTimeout(1000); await sale(p); await p.waitForTimeout(1500);
      expect((await orders(dev1)).length).toBe(3);
      L.powerCut(pc1); await new Promise((r) => setTimeout(r, 3000));
      L.fs.rmSync(pc1.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    });
    expect(pc1.errors).toEqual([]);
  } finally { await pc1.ctx.close().catch(() => {}); }

  const pc2 = await L.computer('pos2', 5175); p = pc2.page; const t0 = Date.now();
  try {
    let dev2;
    await step('Replacement PC: owner sign-in and a new activation key bring it into service', async () => {
      dev2 = await L.activatePos(p, token); await p.waitForTimeout(3000); await L.unlock(p);
      await p.getByRole('button', { name: 'Tables', exact: true }).first().waitFor();
      return `${Math.round((Date.now() - t0) / 1000)}s, same staff PIN works`;
    });
    const start = p.getByRole('button', { name: /START SHIFT/i });
    if (await start.waitFor({ timeout: 6000 }).then(() => true, () => false)) await start.click();
    await step('Replacement PC: every sale that had reached the cloud is back', async () => {
      await p.getByRole('button', { name: 'Orders', exact: true }).first().click(); await p.waitForTimeout(4000);
      const all = p.getByRole('button', { name: /^All( Orders)?( \d+)?$/ }).first(); if (await all.isVisible().catch(() => false)) await all.click();
      const text = await p.locator('body').innerText(); await q.snap(p, 'pos-replacement-orders');
      const found = synced.filter((o) => text.includes(o.n)); expect(found.length).toBe(synced.length); return `${found.length}/${synced.length} orders`;
    });
    await step('Replacement PC: menu and tables are back, and it can sell', async () => { await sale(p); await expect.poll(async () => (await orders(dev2)).length, { timeout: 25000 }).toBe(1); });
    await step('Replacement PC: starts protecting itself', async () => { await expect.poll(async () => (await deviceBackups(dev2)).length, { timeout: 40000 }).toBeGreaterThan(0); });
    await step('KNOWN LIMIT: the sale made offline just before the power cut is gone, it had never left PC1', async () => {
      const total = (await orders(dev1)).length; expect(total).toBe(3); return '3 of 4 sales survive';
    });
    expect(pc2.errors).toEqual([]);
  } finally { await pc2.ctx.close().catch(() => {}); }
  L.fs.writeFileSync(L.path.join(q.reportDir, 'pos-results.json'), JSON.stringify(L.results, null, 2));
  console.log(`RESULT ${L.results.filter((r) => r.ok).length}/${L.results.length} passed; jobs run: ${jobs.status}`);
})().catch((e) => { console.error('ABORTED', q.scrub(e.message).slice(0, 600)); process.exitCode = 1; });
