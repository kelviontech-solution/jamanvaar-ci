// Runs inside the kiosk-backend image (see db-backup.sh), which already ships the S3 client and mailer.
// Secrets arrive as environment variables and are never printed. Data flows through stdin/stdout.
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = Buffer.from('JVDB1'); // same layout as the API's own backups: magic, 12-byte iv, 16-byte tag, body
const env = process.env;

function key() {
  const k = Buffer.from(env.BACKUP_ENCRYPTION_KEY_B64 || '', 'base64');
  if (k.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY_B64 must be 32 bytes, base64 encoded');
  return k;
}
async function stdin() {
  const parts = [];
  for await (const c of process.stdin) parts.push(c);
  return Buffer.concat(parts);
}
const write = (buf) => new Promise((ok, no) => process.stdout.write(buf, (e) => (e ? no(e) : ok())));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
function seal(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}

function s3() {
  const { S3Client } = require('@aws-sdk/client-s3');
  for (const n of ['BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY']) if (!env[n]) throw new Error(`${n} is not set`);
  return new S3Client({
    region: env.BACKUP_S3_REGION || 'auto',
    endpoint: env.BACKUP_S3_ENDPOINT || undefined,
    forcePathStyle: env.BACKUP_S3_FORCE_PATH_STYLE === 'true',
    credentials: { accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID, secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY }
  });
}
async function get(client, Key) {
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const r = await client.send(new GetObjectCommand({ Bucket: env.BACKUP_S3_BUCKET, Key }));
  return Buffer.from(await r.Body.transformToByteArray());
}
// An upload only counts once the same bytes have been read back.
async function putVerified(client, Key, Body) {
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  await client.send(new PutObjectCommand({ Bucket: env.BACKUP_S3_BUCKET, Key, Body, ContentType: 'application/octet-stream' }));
  if (sha(await get(client, Key)) !== sha(Body)) throw new Error(`Read-back of ${Key} does not match what was uploaded`);
  console.error(`verified sha256=${sha(Body)} bytes=${Body.length}`);
}
async function list(client, Prefix) {
  const { ListObjectsV2Command } = require('@aws-sdk/client-s3');
  const all = [];
  let ContinuationToken;
  do {
    const r = await client.send(new ListObjectsV2Command({ Bucket: env.BACKUP_S3_BUCKET, Prefix, ContinuationToken }));
    all.push(...(r.Contents || []));
    ContinuationToken = r.NextContinuationToken;
  } while (ContinuationToken);
  return all;
}

const commands = {
  async encrypt() {
    await write(seal(await stdin()));
  },
  async decrypt() {
    const raw = await stdin();
    if (!raw.subarray(0, 5).equals(MAGIC)) throw new Error('Not a database backup made by db-backup.sh');
    const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(5, 17), { authTagLength: 16 });
    d.setAuthTag(raw.subarray(17, 33));
    await write(Buffer.concat([d.update(raw.subarray(33)), d.final()]));
  },
  async put(Key) {
    await putVerified(s3(), Key, await stdin());
    console.error(`uploaded and read back: ${Key}`);
  },
  async get(Key) {
    await write(await get(s3(), Key));
  },
  async list(prefix = 'database/') {
    for (const o of await list(s3(), prefix)) console.log(`${o.LastModified.toISOString()} ${o.Size} ${o.Key}`);
  },
  async 'latest-full'() {
    const objects = (await list(s3(), 'database/daily/')).filter(o => /\/db-\d{8}T\d{6}Z\.dump\.enc$/.test(o.Key)).sort((a,b) => a.Key.localeCompare(b.Key));
    if (!objects.length) throw new Error('No full off-site database recovery point exists');
    console.log(objects[objects.length - 1].Key);
  },
  async 'audit-store'() {
    const { HeadBucketCommand, GetBucketLifecycleConfigurationCommand } = require('@aws-sdk/client-s3');
    const client = s3();
    await client.send(new HeadBucketCommand({ Bucket: env.BACKUP_S3_BUCKET }));
    const objects = await list(client, '');
    const result = { authenticatedBucketAccess: 'PASS', objects: objects.length, bytes: objects.reduce((n,o) => n + Number(o.Size || 0), 0) };
    if (env.BACKUP_S3_ENDPOINT) {
      const endpoint = env.BACKUP_S3_ENDPOINT.replace(/\/$/, '') + '/' + encodeURIComponent(env.BACKUP_S3_BUCKET);
      const anonymous = await fetch(endpoint, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
      result.anonymousS3Access = anonymous.status === 403 || anonymous.status === 401 ? 'DENIED' : 'REVIEW';
    }
    try {
      const response = await client.send(new GetBucketLifecycleConfigurationCommand({ Bucket: env.BACKUP_S3_BUCKET }));
      result.lifecycle = (response.Rules || []).map(r => ({ id: r.ID, status: r.Status, prefix: r.Filter?.Prefix ?? r.Prefix ?? '', days: r.Expiration?.Days }));
    } catch (e) {
      result.lifecycle = e.name === 'NoSuchLifecycleConfiguration' ? [] : 'BLOCKED: bucket-management permission is unavailable';
    }
    console.log(JSON.stringify(result));
  },
  async 'retention-check'() {
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    const client = s3(), prefix = 'database/readiness/';
    if ((await list(client, prefix)).length) throw new Error('Readiness prefix is not empty; refusing to touch existing test objects');
    const bytes = seal(Buffer.from('Synthetic retention test; no restaurant data'));
    for (const name of ['db-old.dump.enc', 'config-old.tar.gz.enc']) await putVerified(client, prefix + name, bytes);
    await new Promise(r => setTimeout(r, 1500));
    for (const name of ['db-new.dump.enc', 'config-new.tar.gz.enc']) await putVerified(client, prefix + name, bytes);
    await commands.prune(prefix, '0.000001');
    const kept = (await list(client, prefix)).map(o => o.Key).sort();
    const expected = ['config-new.tar.gz.enc', 'db-new.dump.enc'].map(n => prefix + n);
    if (JSON.stringify(kept) !== JSON.stringify(expected)) throw new Error('Retention did not keep the newest database and config independently');
    // Only remove the exact two synthetic objects that this invocation created.
    for (const Key of expected) await client.send(new DeleteObjectCommand({ Bucket: env.BACKUP_S3_BUCKET, Key }));
    console.log('PASS: remote retention deleted expired synthetic objects, preserved both newest kinds, and cleaned only its test objects');
  },
  async 'verify-catalog'() {
    const records = JSON.parse((await stdin()).toString('utf8') || '[]');
    if (!Array.isArray(records)) throw new Error('Expected a backup catalog');
    const client = s3(), queue = [...records];
    let verified = 0, encrypted = 0, failed = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let row; (row = queue.pop()); ) {
        try {
          if (typeof row.key !== 'string' || !row.key.startsWith('restaurants/')) throw Error('Unexpected object scope');
          const raw = await get(client, row.key);
          if (sha(raw) !== row.sha) throw Error('Checksum mismatch');
          if (row.encrypted) {
            if (raw.subarray(0, 5).toString() !== 'JVBK1') throw Error('Unexpected encrypted object format');
            const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(5, 17));
            decipher.setAuthTag(raw.subarray(17, 33));
            const plain = Buffer.concat([decipher.update(raw.subarray(33)), decipher.final()]);
            JSON.parse(require('node:zlib').gunzipSync(plain).toString('utf8'));
            encrypted++;
          }
          verified++;
        } catch { failed++; }
      }
    }));
    console.log(JSON.stringify({ catalog: records.length, verified, encrypted, failed }));
    if (failed) throw new Error('Catalog verification failed; preserve originals and investigate');
  },
  // Only ever deletes under database/: restaurant snapshots follow the API's own retention.
  async prune(prefix, hours) {
    if (!/^database\/[a-z]+\/$/.test(prefix) || !(Number(hours) > 0)) throw new Error('prune needs a database/<kind>/ prefix and an age in hours');
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    const client = s3();
    const objects = (await list(client, prefix)).sort((a, b) => b.LastModified - a.LastModified);
    let n = 0;
    // Configuration and database objects share the daily prefix. Preserve the
    // newest of each kind so a newer config never evicts the final database copy.
    const newest = new Map();
    const kind = (key) => /\/config-/.test(key) ? 'config' : /\/db-/.test(key) ? 'db' : 'other';
    for (const o of objects) if (!newest.has(kind(o.Key))) newest.set(kind(o.Key), o.Key);
    for (const o of objects.filter(o => newest.get(kind(o.Key)) !== o.Key))
      if (Date.now() - o.LastModified.getTime() > Number(hours) * 3600000) {
        await client.send(new DeleteObjectCommand({ Bucket: env.BACKUP_S3_BUCKET, Key: o.Key }));
        n++;
      }
    console.error(`pruned ${n} of ${objects.length} under ${prefix}`);
  },
  // Copies the API's existing on-disk backups into the bucket under the same keys. Needed once, BEFORE the API is
  // switched to the bucket: with a bucket configured it looks for every backup there, including the older ones.
  async 'migrate-objects'(dir) {
    const client = s3();
    const have = new Map((await list(client, 'restaurants/')).map((o) => [o.Key, o.Size]));
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
    let copied = 0, already = 0;
    const work = files.filter((f) => path.relative(dir, f).startsWith(`restaurants${path.sep}`));
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let f; (f = work.pop()); ) {
        const Key = path.relative(dir, f).split(path.sep).join('/');
        const body = fs.readFileSync(f);
        if (have.get(Key) === body.length && sha(await get(client, Key)) === sha(body)) { already++; continue; }
        await putVerified(client, Key, body);
        copied++;
      }
    }));
    console.log(`copied ${copied}, already there ${already}, total ${files.length}. Nothing was deleted from disk.`);
  },
  async mail(subject) {
    const nodemailer = require('nodemailer');
    const to = (env.ALERT_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!env.SMTP_HOST || !to.length) throw new Error('SMTP or the recipient list is not configured');
    const t = nodemailer.createTransport({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), secure: env.SMTP_SECURE === 'true', requireTLS: true, connectionTimeout: 10000, socketTimeout: 20000, auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined });
    await t.sendMail({ from: `"${env.SMTP_FROM_NAME || 'JAMANVAAR'}" <${env.SMTP_FROM_EMAIL || env.SMTP_USER}>`, to, subject, text: (await stdin()).toString('utf8') });
    console.error(`alert emailed to ${to.length} platform owner(s)`);
  }
};

const [, , name, ...args] = process.argv;
if (!commands[name]) { console.error(`usage: ${Object.keys(commands).join(' | ')}`); process.exit(2); }
commands[name](...args).then(() => process.exit(0), (e) => { console.error(`${name}: ${e.message}`); process.exit(1); });
