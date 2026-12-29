// Run checks against the fresh local cluster created by security-readiness-setup.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');
const root = path.resolve(__dirname, '../..');
const dir = fs.readFileSync(path.join(root, '.jamanvaar/security-readiness-current.txt'), 'utf8').trim();
const state = JSON.parse(fs.readFileSync(path.join(dir, 'private-state.json')));
const reportDir = path.join(root, 'docs/reports/production-readiness-2026-12-28');
fs.mkdirSync(reportDir, { recursive: true });
for (const key of ['databaseUrl', 'migrationUrl']) {
  const u = new URL(state[key]);
  if (u.hostname !== '127.0.0.1' || u.port !== '5548' || !/^\/jamanvaar_browser_test_\d+$/.test(u.pathname)) throw Error('Expected isolated local readiness database');
}
async function roles() {
  const app = new Client({ connectionString: state.databaseUrl });
  const mig = new Client({ connectionString: state.migrationUrl });
  await app.connect(); await mig.connect();
  const checks = [];
  const check = (name, pass) => { checks.push({ name, status: pass ? 'PASS' : 'FAIL' }); if (!pass) throw Error(name); };
  try {
    const attrs = (await app.query("SELECT rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,pg_has_role(current_user,'jamanvaar_migrator','MEMBER') AS member FROM pg_roles WHERE rolname=current_user")).rows[0];
    check('Runtime role has no elevated attributes or migration membership', Object.values(attrs).every(v => v === false));
    const owned = (await app.query("SELECT count(*)::int n FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)")).rows[0].n;
    check('Runtime owns no public schema objects', owned === 0);
    const databasePrivileges=(await app.query("SELECT has_database_privilege(current_user,current_database(),'CREATE') AS create,has_database_privilege(current_user,current_database(),'TEMP') AS temp")).rows[0];
    check('Runtime cannot create schemas or temporary tables', !databasePrivileges.create&&!databasePrivileges.temp);
    for (const [name, sql] of [
      ['Runtime cannot create schema objects', 'CREATE TABLE public.readiness_forbidden(id int)'],
      ['Runtime cannot alter tables', 'ALTER TABLE "Restaurant" ADD COLUMN readiness_forbidden int'],
      ['Runtime cannot truncate tables', 'TRUNCATE "Restaurant" CASCADE'],
      ['Runtime cannot become migration role', 'SET ROLE jamanvaar_migrator'],
      ['Runtime cannot modify migration history', 'UPDATE _prisma_migrations SET migration_name=migration_name WHERE false']
    ]) {
      await app.query('BEGIN');
      let denied = false;
      try { await app.query(sql); } catch (e) { denied = e.code === '42501'; }
      finally { await app.query('ROLLBACK'); }
      check(name, denied);
    }
    await mig.query('BEGIN');
    await mig.query('CREATE TABLE readiness_default_grants(id int)');
    check('Migration role can perform DDL', true);
    const grants = (await mig.query("SELECT has_table_privilege('jamanvaar_app','readiness_default_grants','SELECT,INSERT,UPDATE,DELETE') AS dml,has_table_privilege('jamanvaar_app','readiness_default_grants','TRUNCATE') AS truncate")).rows[0];
    check('New objects grant runtime DML without TRUNCATE', grants.dml && !grants.truncate);
    await mig.query('ROLLBACK');
  } finally { await app.end(); await mig.end(); fs.writeFileSync(path.join(reportDir, 'role-checks.json'), JSON.stringify(checks, null, 2)); }
  console.log(`PASS: ${checks.length} separate-role privilege checks`);
}
function apiTests() {
  const fd = fs.openSync(path.join(dir, 'api-tests.log'), 'w', 0o600);
  const resultFile = path.join(dir, 'api-results.json');
  const files = ['tenant-isolation.spec.ts', 'platform-auth.e2e.spec.ts', 'platform-sessions.e2e.spec.ts', 'tenant-session-enforcement.e2e.spec.ts', 'tenant-session-max-age.e2e.spec.ts', 'password-reset.e2e.spec.ts', 'security-headers.e2e.spec.ts', 'security-hardening.unit.spec.ts', 'backup-alerts-and-cleanup.e2e.spec.ts'];
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', ...files.map(f => `test/${f}`), '--reporter=json', '--outputFile', resultFile], { cwd: path.join(root, 'cloud/api'), env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: state.databaseUrl, TEST_DATABASE_URL: state.databaseUrl, JWT_ACCESS_SECRET: state.jwtSecret, BACKUP_ENCRYPTION_KEY_B64: state.encryptionKey, BACKUP_SCHEDULE: 'off', SMTP_HOST: '' }, stdio: ['ignore', fd, fd], windowsHide: true });
  fs.closeSync(fd);
  if (!fs.existsSync(resultFile)) throw Error('API checks did not produce results; inspect private log');
  const data = JSON.parse(fs.readFileSync(resultFile));
  const safe = { status: r.status === 0 ? 'PASS' : 'FAIL', passed: data.numPassedTests, failed: data.numFailedTests, total: data.numTotalTests, files: data.testResults.map(t => ({ file: path.basename(t.name), status: t.status, tests: t.assertionResults.map(a => ({ name: a.title, status: a.status })) })) };
  fs.writeFileSync(path.join(reportDir, 'api-checks.json'), JSON.stringify(safe, null, 2));
  console.log(`${safe.status}: isolated API security/session tests ${safe.passed}/${safe.total}, ${safe.failed} failed`);
  if (r.status !== 0) process.exitCode = 1;
}
async function storageCheck() {
  // Exercise the actual engine used by sqlite_worker.ts, then inspect only our
  // newly created synthetic database file. Never reads a real terminal profile.
  const ts = require('typescript');
  const Module = require('node:module');
  const cache=new Map();
  const load = relative => {
    const filename = path.join(root, relative);
    if(cache.has(filename))return cache.get(filename).exports;
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    const compiled = new Module(filename);
    compiled.filename = filename;
    compiled.paths = Module._nodeModulePaths(path.dirname(filename));
    cache.set(filename,compiled);
    const nativeRequire=compiled.require.bind(compiled);
    compiled.require=id=>{const local=path.resolve(path.dirname(filename),id)+'.ts';return id.startsWith('.')&&fs.existsSync(local)?load(path.relative(root,local)):nativeRequire(id);};
    compiled._compile(code, filename);
    return compiled.exports;
  };
  const { SqlKvEngine } = load('packages/database/src/durable/sql_kv_engine.ts');
  const { NodeSqliteDriver } = load('packages/database/src/durable/node_driver.ts');
  const filename = path.join(dir, `at-rest-probe-${Date.now()}.sqlite3`);
  const marker = 'READINESS_TRANSACTION_BODY_' + Date.now();
  const driver=new NodeSqliteDriver(filename);
  const engine = new SqlKvEngine(driver);
  engine.init();
  engine.applyBatch([{ op: 'set', key: 'probe_orders', value: JSON.stringify([{ id: 'synthetic-order', privateNote: marker }]) }]);
  const {TransactionCipher,openEncryptedEngine}=load('packages/database/src/durable/storage_encryption.ts');
  const key=new TransactionCipher(require('node:crypto').randomBytes(32),require('node:crypto').randomUUID(),'acceptance-probe');
  const encrypted=await openEncryptedEngine(driver,key,'acceptance-probe',async body=>body);
  if(!encrypted.loadAll().probe_orders.includes(marker))throw Error('Converted record was not readable');
  encrypted.close();
  const plaintext = fs.readFileSync(filename).includes(Buffer.from(marker));
  const result = { status: plaintext ? 'FAIL' : 'PASS', check: 'Local transaction body is encrypted at rest', plaintextTransactionFound: plaintext, scope: 'Synthetic SQLite file converted with openEncryptedEngine, the same factory now used by sqlite_worker.ts. Read-back and full recovery precede conversion; the converted record remains readable.' };
  const current=path.join(reportDir,'transaction-storage-check.json'),initial=path.join(reportDir,'transaction-storage-initial-failure.json');
  if(fs.existsSync(current)&&JSON.parse(fs.readFileSync(current)).status==='FAIL'&&!fs.existsSync(initial))fs.copyFileSync(current,initial);
  fs.writeFileSync(path.join(reportDir, 'transaction-storage-check.json'), JSON.stringify(result, null, 2));
  console.log(`${result.status}: local transaction storage encryption acceptance check`);
  if (plaintext) process.exitCode = 1;
}
if (process.argv[2] === 'roles') roles().catch(e => { console.error(e.message); process.exitCode = 1; });
else if (process.argv[2] === 'api-tests') apiTests();
else if (process.argv[2] === 'storage-check') storageCheck().catch(()=>{console.error('FAIL: transaction storage acceptance check');process.exitCode=1;});
else throw Error('Expected roles, api-tests or storage-check');
