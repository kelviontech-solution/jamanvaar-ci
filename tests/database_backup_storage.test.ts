/// <reference path="../cloud/api/test/s3rver.d.ts" />
import { beforeAll, afterAll, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { randomBytes, createCipheriv, createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import S3rver from 's3rver';
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

// Local protocol integration tests. These do not establish independent off-site
// durability, R2 account policy or provider retention configuration.
const dir = mkdtempSync(join(tmpdir(), 'jv-backup-storage-'));
const bucket = 'readiness-test';
const server = new S3rver({ port: 0, address: '127.0.0.1', directory: join(dir, 's3'), silent: true, configureBuckets: [{ name: bucket, configs: [] }] });
let client: S3Client;
let env: NodeJS.ProcessEnv;
function helper(args: string[], input?: Buffer): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((ok, no) => {
    const child = execFile(process.execPath, [resolve('tooling/deployment/db-backup-helper.cjs'), ...args], { env, encoding: 'buffer', windowsHide: true }, (error, stdout, stderr) => error ? no(error) : ok({ stdout, stderr: stderr.toString() }));
    child.stdin!.end(input);
  });
}
beforeAll(async () => {
  const address = await server.run();
  const endpoint = `http://127.0.0.1:${address.port}`;
  env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, BACKUP_ENCRYPTION_KEY_B64: randomBytes(32).toString('base64'), BACKUP_S3_ENDPOINT: endpoint, BACKUP_S3_REGION: 'us-east-1', BACKUP_S3_BUCKET: bucket, BACKUP_S3_ACCESS_KEY_ID: 'S3RVER', BACKUP_S3_SECRET_ACCESS_KEY: 'S3RVER', BACKUP_S3_FORCE_PATH_STYLE: 'true', AWS_REQUEST_CHECKSUM_CALCULATION: 'WHEN_REQUIRED' };
  client = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: 'S3RVER', secretAccessKey: 'S3RVER' }, requestChecksumCalculation: 'WHEN_REQUIRED' });
});
afterAll(async () => {
  client?.destroy();
  await server.close();
  if (!resolve(dir).startsWith(resolve(tmpdir()) + sep + 'jv-backup-storage-')) throw Error('Unexpected temporary directory');
  rmSync(dir, { recursive: true, force: true });
});
const put = (Key: string, Body: Buffer) => client.send(new PutObjectCommand({ Bucket: bucket, Key, Body }));
const get = async (Key: string) => Buffer.from(await (await client.send(new GetObjectCommand({ Bucket: bucket, Key }))).Body!.transformToByteArray());

it('uploads encrypted bytes, verifies SHA256 on read-back and decrypts the downloaded object', async () => {
  const input = Buffer.from('isolated recovery fixture');
  const encrypted = (await helper(['encrypt'], input)).stdout;
  expect(encrypted.includes(input)).toBe(false);
  const uploaded = await helper(['put', 'test/roundtrip.enc'], encrypted);
  expect(uploaded.stderr).toMatch(/verified sha256=[a-f0-9]{64}/);
  const downloaded = (await helper(['get', 'test/roundtrip.enc'])).stdout;
  expect(downloaded).toEqual(encrypted);
  expect((await helper(['decrypt'], downloaded)).stdout).toEqual(input);
}, 20000);

it('repairs a remote object with the correct length but the wrong checksum', async () => {
  const objects = join(dir, 'objects');
  mkdirSync(join(objects, 'restaurants/r'), { recursive: true });
  writeFileSync(join(objects, 'restaurants/r/backup.enc'), 'new!');
  await put('restaurants/r/backup.enc', Buffer.from('old!'));
  expect((await helper(['migrate-objects', objects])).stdout.toString()).toContain('copied 1');
  expect((await get('restaurants/r/backup.enc')).toString()).toBe('new!');
  expect((await helper(['migrate-objects', objects])).stdout.toString()).toContain('already there 1');
}, 20000);

it('retention preserves the newest database AND configuration copy independently', async () => {
  await put('database/daily/db-old.dump.enc', Buffer.from('db'));
  await put('database/daily/config-old.tar.gz.enc', Buffer.from('config'));
  await new Promise(r => setTimeout(r, 1100));
  await put('database/daily/db-new.dump.enc', Buffer.from('db'));
  await put('database/daily/config-new.tar.gz.enc', Buffer.from('config'));
  await new Promise(r => setTimeout(r, 50));
  await helper(['prune', 'database/daily/', '0.000001']);
  const remaining = (await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'database/daily/' }))).Contents!.map(o => o.Key).sort();
  expect(remaining).toEqual(['database/daily/config-new.tar.gz.enc', 'database/daily/db-new.dump.enc']);
}, 20000);

it('verifies stored catalog checksums and authenticated restaurant backup contents', async () => {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',Buffer.from(env.BACKUP_ENCRYPTION_KEY_B64!,'base64'),iv);
  const body=Buffer.concat([cipher.update(gzipSync(Buffer.from('{"fixture":true}'))),cipher.final()]);
  const raw=Buffer.concat([Buffer.from('JVBK1'),iv,cipher.getAuthTag(),body]);
  const key='restaurants/catalog/fixture.enc';
  await put(key,raw);
  const row={key,sha:createHash('sha256').update(raw).digest('hex'),encrypted:true};
  const result=JSON.parse((await helper(['verify-catalog'],Buffer.from(JSON.stringify([row])))).stdout.toString());
  expect(result).toEqual({catalog:1,verified:1,encrypted:1,failed:0});
  await expect(helper(['verify-catalog'],Buffer.from(JSON.stringify([{...row,sha:'0'.repeat(64)}])))).rejects.toThrow();
},20000);

it('selects the newest full snapshot by its backup timestamp after historical reuploads', async () => {
  const old='database/daily/db-20260101T000000Z.dump.enc', latest='database/daily/db-20261228T000000Z.dump.enc';
  await put(old,Buffer.from('old'));
  await put(latest,Buffer.from('new'));
  await put(old,Buffer.from('old'));
  expect((await helper(['latest-full'])).stdout.toString().trim()).toBe(latest);
},20000);
