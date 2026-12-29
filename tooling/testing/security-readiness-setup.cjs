// Creates a separate loopback-only PostgreSQL cluster and fresh test database.
// Never reads a production DATABASE_URL or reuses/deletes an existing profile.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');
const root = path.resolve(__dirname, '../..');
const prefix = process.env.QA_STATE_PREFIX === 'owner-onboarding' ? 'owner-onboarding' : 'security-readiness';
const dir = path.join(root, '.jamanvaar', `${prefix}-${Date.now()}`);
const pgBin = process.env.QA_PG_BIN || 'C:/Program Files/PostgreSQL/18/bin';
const port = Number(process.env.QA_PG_PORT || 5548);
if (![5548, 5550].includes(port)) throw Error('Expected a reserved isolated QA port');
const secret = () => crypto.randomBytes(36).toString('base64url');
function run(label, binary, args, env = process.env) {
  // Use file handles: on Windows a PostgreSQL background child can retain a pipe
  // and keep spawnSync waiting even after pg_ctl itself has finished.
  const fd = fs.openSync(path.join(dir, `${label}.log`), 'w', 0o600);
  const r = spawnSync(binary, args, { cwd: path.join(root, 'cloud/api'), env, stdio: ['ignore', fd, fd], windowsHide: true });
  fs.closeSync(fd);
  if (r.status !== 0) throw Error(`${label} failed; inspect its private log (no credentials in public output)`);
}
async function main() {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const adminPassword = secret(), appPassword = secret(), migrationPassword = secret();
  const passwordFile = path.join(dir, 'init-password');
  fs.writeFileSync(passwordFile, adminPassword, { mode: 0o600 });
  run('initdb', path.join(pgBin, 'initdb.exe'), ['-D', path.join(dir, 'pgdata'), '-U', 'postgres', '--pwfile', passwordFile, '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C']);
  fs.unlinkSync(passwordFile);
  run('pg-start', path.join(pgBin, 'pg_ctl.exe'), ['-D', path.join(dir, 'pgdata'), '-l', path.join(dir, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start']);
  const dbName = `jamanvaar_browser_test_${Date.now()}`;
  const url = (user, pass, database) => `postgresql://${user}:${pass}@127.0.0.1:${port}/${database}`;
  const adminUrl = url('postgres', adminPassword, 'postgres');
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE ROLE jamanvaar_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${appPassword}'`);
  await admin.query(`CREATE DATABASE "${dbName}" OWNER jamanvaar_app`);
  await admin.end();
  const databaseUrl = url('jamanvaar_app', appPassword, dbName);
  const migrationUrl = url('jamanvaar_migrator', migrationPassword, dbName);
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl };
  run('migrate-initial', process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], env);
  run('role-split', path.join(pgBin, 'psql.exe'), ['-X', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-f', path.join(root, 'tooling/deployment/split-database-roles.sql')], { ...env, PGPASSWORD: adminPassword, MIGRATION_DB_PASSWORD: migrationPassword });
  run('migrate-separated', process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], { ...env, DATABASE_URL: migrationUrl });
  const state = { databaseUrl, databaseName: dbName, migrationUrl, adminUrl, port: 4010, pgPort: port, pgBin, platformEmail: 'qa-platform@example.invalid', platformPassword: secret(), ownerPassword: secret(), jwtSecret: secret(), encryptionKey: crypto.randomBytes(32).toString('base64'), stamp: Date.now() };
  fs.writeFileSync(path.join(dir, 'private-state.json'), JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.writeFileSync(path.join(root, '.jamanvaar', `${prefix}-current.txt`), dir);
  run('seed', process.execPath, ['dist/prisma/seed.js'], { ...env, SEED_DEMO_DATA: 'false', SEED_SUPER_ADMIN_EMAIL: state.platformEmail, SEED_SUPER_ADMIN_PASSWORD: state.platformPassword });
  console.log('PASS: fresh local test database migrated, role split applied and migration login verified.');
  console.log('Private state directory: ' + dir);
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
