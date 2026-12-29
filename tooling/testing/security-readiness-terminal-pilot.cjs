// Protected recovery and same-profile restart checks on isolated browser devices.
// This verifies existing storage behavior, not an unimplemented transaction cipher.
const crypto = require('node:crypto');
const q = require('../qa/browser-audit-lib.cjs');
if (!/^jamanvaar_browser_test_\d+$/.test(q.state.databaseName)) throw Error('Expected disposable test database');
const recoveryModule = '/@fs/' + q.path.join(q.root, 'packages/database/src/durable/protected_recovery.ts').replace(/\\/g, '/');
async function metrics(page) {
  return page.evaluate(async () => {
    const store = window.__jamanvaarStorage;
    if (!store) throw Error('SQLite storage is not attached');
    await store.flush();
    const snapshot = await store.exportRecovery('readiness-metrics');
    const collections = {};
    for (const [key, text] of Object.entries(snapshot.values)) {
      if (!/(orders|kots|menu_items|tables|inventory_items)$/.test(key)) continue;
      try { const value = JSON.parse(text); if (Array.isArray(value)) collections[key] = value.map(v => v.id).filter(Boolean).sort(); } catch {}
    }
    return { collections, healthy: store.health().ok, commands: snapshot.commands.length };
  });
}
async function main() {
  const secrets = {};
  const recoveryDir=q.path.join(q.privateDir,`pilot-recovery-${Date.now()}`);
  q.fs.mkdirSync(recoveryDir,{mode:0o700});
  try {
    for (const app of ['pos', 'admin', 'captain', 'kds', 'kiosk']) {
      let page = await q.open(app);
      const passphrase = crypto.randomBytes(36).toString('base64url');
      secrets[app] = passphrase;
      let before;
      await q.test(page, 'Protected full local recovery export verifies before restart', async () => {
        await page.waitForFunction(() => !!window.__jamanvaarStorage, null, { timeout: 20000 });
        const result = await page.evaluate(async ({ passphrase, recoveryModule, scope }) => {
          const store = window.__jamanvaarStorage;
          const snapshot = await store.exportRecovery(scope);
          const { protectRecovery, unprotectRecovery } = await import(recoveryModule);
          const encrypted = await protectRecovery(snapshot, passphrase);
          const restored = await unprotectRecovery(encrypted, passphrase, scope);
          return { encrypted, verified: JSON.stringify(restored) === JSON.stringify(snapshot), values: Object.keys(snapshot.values).length, commands: snapshot.commands.length };
        }, { passphrase, recoveryModule, scope: `readiness:${app}:${q.state.restaurantA.id}` });
        q.expect(result.verified).toBe(true);
        q.fs.writeFileSync(q.path.join(recoveryDir, `pilot-${app}-recovery.json.enc`), result.encrypted, { mode: 0o600 });
        before = await metrics(page);
        q.expect(before.healthy).toBe(true);
        return { protected: true, verified: true, values: result.values, commands: result.commands };
      });
      await page._audit.ctx.close();
      page = await q.open(app);
      await q.test(page, 'Same test device restarts with committed records and replay history intact', async () => {
        q.expect(before).toBeTruthy();
        await page.waitForFunction(() => !!window.__jamanvaarStorage, null, { timeout: 20000 });
        const after = await metrics(page);
        for (const [key, ids] of Object.entries(before.collections)) for (const id of ids) q.expect(after.collections[key] || []).toContain(id);
        q.expect(after.commands).toBeGreaterThanOrEqual(before.commands);
        q.expect(after.healthy).toBe(true);
        await q.snap(page, `pilot-${app}-restart`);
        return { retainedCollections: Object.keys(before.collections).length, healthy: true, replayHistoryPreserved: true, profileReset: false };
      });
      await page._audit.ctx.close();
    }
  } finally {
    q.fs.writeFileSync(q.path.join(recoveryDir, 'pilot-recovery-passphrases.json'), JSON.stringify(secrets), { mode: 0o600 });
    await q.close();
  }
}
main().catch(async () => { await q.close(); console.error('FAIL: isolated terminal recovery pilot; inspect sanitized test matrix'); process.exitCode = 1; });
