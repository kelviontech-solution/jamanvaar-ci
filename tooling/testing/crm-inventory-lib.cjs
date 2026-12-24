// Shared helpers for the CRM & inventory browser tests (isolated QA harness only; see tooling/qa/browser-audit-runtime.cjs).
const q = require('../qa/browser-audit-lib.cjs');
async function ensureAdminSession(a) {
  for (let i = 0; i < 2; i++) {
    const again = a.getByRole('button', { name: 'Sign in again', exact: true });
    const pw = a.getByPlaceholder('Enter owner password');
    if (await again.isVisible().catch(() => false)) { await again.click(); await a.waitForTimeout(1000); }
    if (!(await pw.isVisible().catch(() => false))) return;
    const code = a.getByPlaceholder('e.g. JM9876543210');
    if (await code.isVisible().catch(() => false)) await code.fill(q.state.restaurantA.restaurantCode);
    await pw.fill(q.state.ownerPassword);
    const login = a.waitForResponse((r) => r.url().endsWith('/tenant-auth/login-owner'), { timeout: 20000 });
    await a.locator('button[type=submit]').click();
    q.expect((await login).status()).toBe(200);
    await a.waitForTimeout(3500);
  }
}
async function nav(a, label) {
  const btn = a.getByRole('button', { name: label, exact: true }).first();
  await btn.click();
  await a.waitForTimeout(1200);
}
module.exports = { q, ensureAdminSession, nav };
