// Restaurant Admin and Super Admin backup screens, in real browsers on the ISOLATED QA harness only (see backup-recovery-e2e.cjs).
const L = require('./backup-recovery-lib.cjs');
const { ensureAdminSession } = require('./crm-inventory-lib.cjs');
const { q, A, step, call, sql } = L; const expect = q.expect;
const count = async (where) => (await sql(`select count(*)::int n from "Backup" where "restaurantId"=$1 and status='COMPLETED' and ${where}`, [A.id]))[0].n;

async function admin() {
  const a = await q.open('admin'); await ensureAdminSession(a);
  await a.goto('http://localhost:5176/restaurant-admin/backup', { waitUntil: 'domcontentloaded' }); await a.waitForTimeout(2500); await ensureAdminSession(a);
  await step('Restaurant Admin: backup page shows device, daily, weekly and monthly copies', async () => {
    await a.getByRole('heading', { name: 'Automatic backups' }).waitFor({ timeout: 20000 });
    for (const t of ['Daily restaurant copy', 'Weekly archive', 'Monthly archive']) await a.getByText(t).first().waitFor({ timeout: 20000 });
    await expect(a.getByText(/Backups verified|Changes waiting to sync/).first()).toBeVisible({ timeout: 40000 });
    await q.snap(a, 'admin-backup-page');
  });
  await step('Restaurant Admin: warns honestly while copies are only on the server', async () => { await a.getByText(/Copies are on the API server only/).waitFor(); });
  await step('Restaurant Admin: "Back up this device" uploads a new verified copy', async () => {
    const before = await count(`"deviceId" is not null`); await a.getByRole('button', { name: 'Back up this device' }).click();
    await expect.poll(() => count(`"deviceId" is not null`), { timeout: 30000 }).toBeGreaterThan(before);
  });
  await step('Restaurant Admin: "Save extra copy" appears in history, and the type filter works', async () => {
    const before = await count(`"sourceKind"='TENANT'`); await a.getByRole('button', { name: 'Save extra copy' }).click();
    await expect.poll(() => count(`"sourceKind"='TENANT'`), { timeout: 30000 }).toBe(before + 1);
    await a.getByLabel('Backup type').selectOption('MONTHLY'); await a.getByText(/\/ MONTHLY \//).first().waitFor();
    expect(await a.getByText(/\/ DAILY \//).count()).toBe(0); await q.snap(a, 'admin-backup-history-monthly');
  });
}
async function superAdmin(token) {
  const pc = await L.computer('super', 5180); const p = pc.page;
  try {
    await step('Super Admin: sign in with one-time code', async () => {
      await p.getByPlaceholder('e.g. superadmin@jamanvaar.app').fill(q.state.platformEmail); await p.getByPlaceholder('Enter your password').fill(q.state.platformPassword);
      await p.locator('button[type=submit]').click(); await p.getByPlaceholder('123456').waitFor();
      const mail = JSON.parse(L.fs.readFileSync(L.path.join(q.privateDir, 'private-mail.json'))); await p.getByPlaceholder('123456').fill(mail[q.state.platformEmail].otp);
      await p.locator('button[type=submit]').click(); await p.waitForURL('http://localhost:5180/');
    });
    await p.goto('http://localhost:5180/backups'); await p.waitForTimeout(3000);
    await step('Super Admin: recovery dashboard counts and storage status', async () => {
      await p.getByRole('heading', { name: 'Recovery readiness' }).waitFor(); await p.getByText(A.name).first().waitFor();
      const h = await call('GET', '/platform/backups/storage-health', token); expect(h.body.ok && h.body.encryptionEnabled).toBe(true); expect(h.body.offsite).toBe(false);
      await q.snap(p, 'super-backups-dashboard'); return h.body.storageNote;
    });
    await step('Super Admin: verify and restore-test a snapshot from the page', async () => {
      const [b] = await sql(`select id from "Backup" where "restaurantId"=$1 and cadence='DAILY' order by "createdAt" desc limit 1`, [A.id]);
      const v = await call('POST', `/platform/backups/${b.id}/verify`, token, {}); const t = await call('POST', `/platform/backups/${b.id}/test-restore`, token, {});
      expect([v.body.verificationStatus, t.body.ok]).toEqual(['VERIFIED', true]);
      await p.reload(); await p.waitForTimeout(3000); await q.snap(p, 'super-backups-after-test');
    });
    await step('Super Admin: bulk export finishes with a manifest', async () => {
      const e = await call('POST', '/platform/backups/exports', token, {}); let s;
      await expect.poll(async () => { s = (await call('GET', `/platform/backups/exports/${e.body.id}`, token)).body; return s.state; }, { timeout: 40000 }).toBe('Ready');
      return `${s.processed}/${s.total} restaurants`;
    });
    expect(pc.errors).toEqual([]);
  } finally { await pc.ctx.close(); }
}
(async () => {
  const token = await L.platformToken();
  await step('Scheduled jobs create daily, weekly, monthly and hourly copies and restore-test them', async () => {
    const r = await call('POST', '/platform/jobs/run', token, {}); const by = Object.fromEntries(r.body.results.map((x) => [x.name, x]));
    for (const c of ['DAILY', 'WEEKLY', 'MONTHLY', 'HOURLY']) expect(await count(`cadence='${c}'`)).toBeGreaterThan(0);
    expect(r.body.results.filter((x) => !x.ok).map((x) => x.name + ': ' + x.error)).toEqual([]);
    return `restore tests ${JSON.stringify(by['backup-restore-test']?.result)}, alert email job ${JSON.stringify(by['backup-alert-email']?.result)}`;
  });
  await Promise.all([admin(), superAdmin(token)]);
  L.fs.writeFileSync(L.path.join(q.reportDir, 'console-results.json'), JSON.stringify(L.results, null, 2));
  console.log(`RESULT ${L.results.filter((r) => r.ok).length}/${L.results.length} passed`); await q.close();
})().catch(async (e) => { console.error('ABORTED', q.scrub(e.message).slice(0, 600)); process.exitCode = 1; await q.close().catch(() => {}); });
