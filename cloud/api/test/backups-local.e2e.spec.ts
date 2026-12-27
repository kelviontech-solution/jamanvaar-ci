import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

// ConfigModule validates the environment when AppModule is first imported, so this must be hoisted:
// no S3 at all (backups fall back to the server's own disk) and an encryption key.
const { LOCAL_DIR } = vi.hoisted(() => {
  const { mkdtempSync: mk } = require('fs');
  const { tmpdir: tmp } = require('os');
  const { join: j } = require('path');
  const dir = mk(j(tmp(), 'jv-backups-'));
  for (const k of ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_REGION', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY', 'BACKUP_S3_FORCE_PATH_STYLE']) process.env[k] = '';
  process.env.BACKUP_LOCAL_DIR = dir;
  process.env.BACKUP_SCHEDULE = 'daily'; // scheduling is off under test unless asked for
  process.env.BACKUP_ENCRYPTION_KEY_B64 = Buffer.alloc(32, 7).toString('base64');
  return { LOCAL_DIR: dir as string };
});

import { createTestApp, createTestPlatformUser, platformLogin, removeDefaultGst } from './helpers';
import { PrismaService } from '../src/prisma/prisma.service';
import { BackupStorageService } from '../src/modules/backups/backup-storage.service';
import { BackupsService } from '../src/modules/backups/backups.service';
import { QrPublicService } from '../src/modules/qr/qr-public.service';
import { newPublicOrderId } from '../src/modules/qr/qr.support';

/**
 * BUG-071/072/073/074: backups could not be created without S3, were never encrypted, never expired,
 * never recorded a failure, were never taken automatically, and "restore" did nothing.
 */
describe('Backups: local storage, encryption, failures, retention, schedule, restore (BUG-071..074)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const email = `bk-local-${stamp}@example.com`;
  const password = 'correct-horse-battery-staple';
  let token: string;
  let restaurantId: string;
  let otherRestaurantId: string;
  let originalOrderId: string;
  let originalBranchId: string;
  let originalDeviceId: string;
  const originalPublicId = newPublicOrderId();

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const api = (method: 'get' | 'post', url: string) => auth(request(app.getHttpServer())[method](url));
  const rows = () => prisma.runAsPlatform((tx) => tx.backup.findMany({ where: { restaurantId }, orderBy: { createdAt: 'asc' } }));
  const filesOnDisk = (): string[] => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
    return walk(LOCAL_DIR);
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await createTestPlatformUser(prisma, { email, password });
    token = (await platformLogin(app, email, password)).body.accessToken;
    const mk = async (label: string) =>
      (await api('post', '/api/v1/restaurants').send({ name: `TEST BkLocal ${label} ${stamp}`, ownerName: `Owner ${label}`, ownerEmail: `bk-${label}-${stamp}@example.com` })).body.restaurant.id as string;
    restaurantId = await mk('a');
    await removeDefaultGst(prisma, restaurantId);
    otherRestaurantId = await mk('b');
    await prisma.runAsPlatform((tx) =>
      tx.syncedEntity.createMany({
        data: [
          { restaurantId, entityType: 'MENU_ITEM', externalId: 'dish-1', payload: { id: 'dish-1', name: 'Paneer Tikka' } },
          { restaurantId, entityType: 'MENU_ITEM', externalId: 'dish-2', payload: { id: 'dish-2', name: 'Dal Makhani' } }
        ]
      })
    );
    await prisma.runAsPlatform(async tx => {
      originalBranchId = (await tx.branch.findFirstOrThrow({ where: { restaurantId } })).id;
      originalDeviceId = (await tx.device.create({ data: { restaurantId, branchId: originalBranchId, type: 'KIOSK', name: 'Original backup device' } })).id;
      const order = await tx.syncedOrder.create({
        data: { restaurantId, branchId: originalBranchId, deviceId: originalDeviceId, externalOrderId: `bk-ord-${stamp}`, source: 'QR', publicOrderId: originalPublicId, meta: { qrBrowserSession: 'original-backup-guest' }, createdAt: new Date('2026-10-01T12:00:00Z'), orderType: 'DINE_IN', status: 'COMPLETED', items: [{ name: 'Tea', quantity: 1, lineTotal: 5000 }], subtotal: 5000, taxAmount: 250, totalAmount: 5250, paymentStatus: 'SUCCESS' }
      });
      originalOrderId = order.id;
      await tx.orderPaymentEntry.create({ data: { restaurantId, orderId: order.id, kind: 'COLLECTION', amount: 5250, method: 'CASH', reference: `backup-collection-${stamp}` } });
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.runAsPlatform((tx) => tx.restaurant.deleteMany({ where: { id: { in: [restaurantId, otherRestaurantId].filter(Boolean) } } }));
    await prisma.platformUser.deleteMany({ where: { email } });
    await app.close();
    rmSync(LOCAL_DIR, { recursive: true, force: true });
  });

  it('creates a backup with no S3 configured, and says it is stored locally (BUG-071)', async () => {
    const res = await api('post', `/api/v1/platform/backups/${restaurantId}/trigger`);
    expect(res.status).toBe(201);
    const fleet = await api('get', '/api/v1/platform/backups');
    expect(fleet.body.stats).toMatchObject({ storageMode: 'local', offsite: false });
    expect(fleet.body.stats.storageNote).toMatch(/this server/i);
  });

  it('reports fleet coverage and scopes menu previews to menu data', async () => {
    const [row] = await rows();
    const health = await api('get','/api/v1/platform/backups/health').expect(200);
    expect(health.body.find((r:any)=>r.id===otherRestaurantId).last).toBeFalsy();
    const preview=await api('post',`/api/v1/platform/backups/${row.id}/preview-restore`).send({scope:'MENU'}).expect(201);
    expect(preview.body.previewSummary).toMatchObject({scope:'MENU',willRestore:{syncedOrders:0,syncedEntities:2}});
    const report=await api('get',`/api/v1/platform/backups/${row.id}/report/csv`).expect(200);
    expect(report.text).toContain('Paneer Tikka');
    const copy=await app.get(BackupsService).report(row.id,'encrypted','test');
    expect(copy.equals(await app.get(BackupStorageService).downloadRaw(row.storageKey))).toBe(true);
  });

  it('encrypts what it stores (BUG-074): the file on disk is neither JSON nor gzip and holds no readable data', async () => {
    const [row] = await rows();
    expect(row.encrypted).toBe(true);
    const file = filesOnDisk().find((f) => f.endsWith(row.storageKey.split('/').pop()!))!;
    const bytes = readFileSync(file);
    expect(bytes.subarray(0, 2).toString('hex')).not.toBe('1f8b'); // not plain gzip
    expect(bytes.toString('latin1')).not.toContain('Paneer Tikka');
    expect(bytes.toString('latin1')).not.toContain(`TEST BkLocal a ${stamp}`);
  });

  it('decrypts for an authorised download, returning the original JSON', async () => {
    const [row] = await rows();
    const res = await api('get', `/api/v1/restaurants/${restaurantId}/backups/${row.id}/file`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/json/);
    expect(res.body.restaurant.id).toBe(restaurantId);
    expect(JSON.stringify(res.body)).toContain('Paneer Tikka');

    const dl = await api('get', `/api/v1/restaurants/${restaurantId}/backups/${row.id}/download`);
    expect(dl.body.url).toContain(`/api/v1/restaurants/${restaurantId}/backups/${row.id}/file`);
  });

  it('a tampered file no longer verifies, and cannot be restored', async () => {
    const [row] = await rows();
    const file = filesOnDisk().find((f) => f.endsWith(row.storageKey.split('/').pop()!))!;
    const original = readFileSync(file);
    const damaged = Buffer.from(original);
    damaged[damaged.length - 5] ^= 0xff;
    require('fs').writeFileSync(file, damaged);
    const res = await api('post', `/api/v1/platform/backups/${row.id}/verify`);
    expect(res.body.verificationStatus).toBe('CORRUPT');
    require('fs').writeFileSync(file, original);
    expect((await api('post', `/api/v1/platform/backups/${row.id}/verify`)).body.verificationStatus).toBe('VERIFIED');
  });

  it('records a failed attempt with its reason instead of leaving no trace (BUG-074)', async () => {
    const storage = app.get(BackupStorageService);
    const real = storage.upload.bind(storage);
    storage.upload = async () => { throw new Error('disk is full'); };
    const before = (await rows()).length;
    const res = await api('post', `/api/v1/platform/backups/${restaurantId}/trigger`);
    storage.upload = real;
    expect(res.status).toBeGreaterThanOrEqual(500);
    const after = await rows();
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1]).toMatchObject({ status: 'FAILED', errorMessage: expect.stringMatching(/disk is full/) });
    const fleet = await api('get', '/api/v1/platform/backups');
    expect(fleet.body.stats.failed).toBeGreaterThanOrEqual(1);
  });

  it('deletes backups past their retention, file and row, and keeps recent ones (BUG-074)', async () => {
    const svc = app.get(BackupsService);
    const old = await svc.createBackup(restaurantId, { note: 'old' }, { method: 'MANUAL' });
    await prisma.runAsPlatform((tx) => tx.backup.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 45 * 86400_000) } }));
    const filesBefore = filesOnDisk().length;
    const res = await svc.applyRetention();
    expect(res.deleted).toBeGreaterThanOrEqual(1);
    expect((await rows()).find((r) => r.id === old.id)).toBeUndefined();
    expect(filesOnDisk().length).toBeLessThan(filesBefore);
    expect((await rows()).some((r) => r.status === 'COMPLETED')).toBe(true);
  });

  it('takes an independent daily cloud copy despite a recent device or manual backup', async () => {
    const svc = app.get(BackupsService);
    await svc.createBackup(restaurantId,{test:'device'},{method:'AUTOMATIC',deviceId:originalDeviceId});
    const res = await svc.snapshotStaleRestaurants();
    expect((await rows()).filter(row=>row.cadence==='DAILY' && !row.deviceId)).toHaveLength(1);
    expect(res.failed).toBe(0);
    // otherRestaurant has never been backed up and has no synced data yet: it is snapshotted too (its
    // restaurant record and staff are worth having). Device uploads cannot satisfy this schedule.
    const forOther = await prisma.runAsPlatform((tx) => tx.backup.count({ where: { restaurantId: otherRestaurantId } }));
    expect(forOther).toBe(1);
    const again = await svc.snapshotStaleRestaurants();
    expect(again.created).toBe(0);
  });

  it('takes a weekly-cadence snapshot independent of the daily sweep, with a longer retention, once per 7 days', async () => {
    const svc = app.get(BackupsService);
    const ours = { restaurantId: { in: [restaurantId, otherRestaurantId] } };
    expect(await prisma.runAsPlatform((tx) => tx.backup.count({ where: { ...ours, cadence: 'WEEKLY' } }))).toBe(0);
    const res = await svc.snapshotWeeklyRestaurants();
    expect(res.failed).toBe(0);
    // Both restaurants already have a DAILY backup from the previous test (so the daily sweep would
    // skip them), but neither has ever had a WEEKLY one -- the two sweeps track completely separately.
    const weeklyRows = await prisma.runAsPlatform((tx) => tx.backup.findMany({ where: { ...ours, cadence: 'WEEKLY' } }));
    expect(weeklyRows.map((r) => r.restaurantId).sort()).toEqual([otherRestaurantId, restaurantId].sort());
    for (const row of weeklyRows) expect(row).toMatchObject({ method: 'AUTOMATIC', status: 'COMPLETED', retentionDays: 90 });
    const again = await svc.snapshotWeeklyRestaurants();
    expect(again.created).toBe(0);
  });

  it('restores the data the cloud holds, after a real safety snapshot (BUG-073)', async () => {
    const snap = await api('post', `/api/v1/platform/backups/${restaurantId}/trigger`);
    const backupId = snap.body.id;
    // Lose data after the snapshot.
    await prisma.runAsPlatform((tx) => tx.syncedEntity.deleteMany({ where: { restaurantId } }));
    await prisma.runAsPlatform((tx) => tx.syncedOrder.deleteMany({ where: { restaurantId } }));

    const preview = await api('post', `/api/v1/platform/backups/${backupId}/preview-restore`).send({ targetType: 'PRODUCTION_RESTORE' });
    expect(preview.body.previewSummary.restorableInCloud).toBe(true);
    expect(preview.body.previewSummary.willRestore).toMatchObject({ syncedEntities: 2, syncedOrders: 1 });
    expect(preview.body.previewSummary.notRestored.join(' ')).toMatch(/staff|devices/i);

    const before = await prisma.runAsPlatform((tx) => tx.backup.count({ where: { restaurantId } }));
    expect((await api('post', `/api/v1/platform/backups/restore-jobs/${preview.body.id}/confirm`).send({})).status).toBe(400);
    const done = await api('post', `/api/v1/platform/backups/restore-jobs/${preview.body.id}/confirm`).send({ confirmed: true });
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ status: 'COMPLETED', restored: { syncedEntities: 2, syncedOrders: 1 } });

    expect(await prisma.runAsPlatform((tx) => tx.syncedEntity.count({ where: { restaurantId } }))).toBe(2);
    expect(await prisma.runAsPlatform((tx) => tx.syncedOrder.count({ where: { restaurantId } }))).toBe(1);
    const recovered = await prisma.runAsPlatform(tx => tx.syncedOrder.findUniqueOrThrow({ where: { id: originalOrderId }, include: { paymentEntries: true } }));
    expect(recovered).toMatchObject({ source: 'QR', branchId: originalBranchId, deviceId: originalDeviceId, publicOrderId: originalPublicId, createdAt: new Date('2026-10-01T12:00:00Z') });
    expect(recovered.paymentEntries).toHaveLength(1);
    expect(recovered.paymentEntries[0]).toMatchObject({ kind: 'COLLECTION', amount: 5250, reference: `backup-collection-${stamp}` });
    const guestStatus = app.get(QrPublicService);
    expect((await guestStatus.orderStatus(originalPublicId, undefined, 'original-backup-guest')).balance).toMatchObject({ collectedPaise: 5250, outstandingPaise: 0 });
    await expect(guestStatus.orderStatus(originalPublicId, undefined, 'another-guest')).rejects.toThrow('Order not found');
    // A safety snapshot was really taken before anything was overwritten.
    expect(await prisma.runAsPlatform((tx) => tx.backup.count({ where: { restaurantId } }))).toBe(before + 1);
    expect((await api('post', `/api/v1/platform/backups/restore-jobs/${preview.body.id}/confirm`).send({ confirmed: true })).status).toBe(409);
  });

  // security-audit (Phase 5): "off-site backups with tested restore" -- verify/checksum only
  // ever proved the bytes were intact, never that the restore itself would actually apply
  // (a constraint violation, a missing branch reference etc. were invisible to it). testRestore
  // runs the real restore write path inside a transaction that is always rolled back.
  it('testRestore proves a healthy backup would apply, and changes nothing for real', async () => {
    const snap = await api('post', `/api/v1/platform/backups/${restaurantId}/trigger`);
    const backupId = snap.body.id;

    const entitiesBefore = await prisma.runAsPlatform((tx) => tx.syncedEntity.count({ where: { restaurantId } }));
    const ordersBefore = await prisma.runAsPlatform((tx) => tx.syncedOrder.count({ where: { restaurantId } }));
    const backupsBefore = await prisma.runAsPlatform((tx) => tx.backup.count({ where: { restaurantId } }));

    const res = await api('post', `/api/v1/platform/backups/${backupId}/test-restore`).send({});
    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    // syncedEntities/syncedOrders count what the dry run actually applied (an already-settled
    // order with confirmed collection evidence is "protected", not re-applied) -- what matters
    // here is that every entity/order in the snapshot is accounted for as applied or protected.
    expect(res.body.wouldRestore.syncedEntities + res.body.wouldRestore.protectedEntities).toBe(entitiesBefore);
    expect(res.body.wouldRestore.syncedOrders + res.body.wouldRestore.protectedOrders).toBe(ordersBefore);

    // Nothing was actually written: no change to live data, and -- unlike a real confirmed
    // restore -- no safety snapshot was taken, because there was nothing to protect against.
    expect(await prisma.runAsPlatform((tx) => tx.syncedEntity.count({ where: { restaurantId } }))).toBe(entitiesBefore);
    expect(await prisma.runAsPlatform((tx) => tx.syncedOrder.count({ where: { restaurantId } }))).toBe(ordersBefore);
    expect(await prisma.runAsPlatform((tx) => tx.backup.count({ where: { restaurantId } }))).toBe(backupsBefore);

    const logged = await prisma.runAsPlatform((tx) => tx.auditLog.findFirst({ where: { action: 'BACKUP_RESTORE_TEST_PASSED', restaurantId }, orderBy: { createdAt: 'desc' } }));
    expect(logged).toBeTruthy();

    // The real thing still works normally afterward -- the rolled-back dry run left no residue.
    const preview = await api('post', `/api/v1/platform/backups/${backupId}/preview-restore`).send({ targetType: 'PRODUCTION_RESTORE' });
    expect(preview.body.previewSummary.restorableInCloud).toBe(true);
  });

  it('testRestore reports a tampered backup as failing at the integrity stage, not a false pass', async () => {
    const snap = await api('post', `/api/v1/platform/backups/${restaurantId}/trigger`);
    const row = await prisma.runAsPlatform((tx) => tx.backup.findUniqueOrThrow({ where: { id: snap.body.id } }));
    const file = filesOnDisk().find((f) => f.endsWith(row.storageKey.split('/').pop()!))!;
    const original = readFileSync(file);
    const damaged = Buffer.from(original);
    damaged[damaged.length - 5] ^= 0xff;
    require('fs').writeFileSync(file, damaged);
    try {
      const res = await api('post', `/api/v1/platform/backups/${row.id}/test-restore`).send({});
      expect(res.status).toBe(201);
      expect(res.body.ok).toBe(false);
      expect(res.body.stage).toBe('integrity');
    } finally {
      require('fs').writeFileSync(file, original);
    }
  });

  it('preserves a newer live refund instead of overwriting it with an older snapshot', async () => {
    const snapshot = await api('post', `/api/v1/platform/backups/${restaurantId}/trigger`);
    await prisma.runAsPlatform(async tx => {
      await tx.orderPaymentEntry.create({ data: { restaurantId, orderId: originalOrderId, kind: 'REFUND', amount: 1000, method: 'CASH', reference: `backup-live-refund-${stamp}` } });
      await tx.syncedOrder.update({ where: { id: originalOrderId }, data: { paymentStatus: 'PARTIALLY_REFUNDED', meta: { refundAmountPaise: 1000 } } });
    });
    const preview = await api('post', `/api/v1/platform/backups/${snapshot.body.id}/preview-restore`).send({ targetType: 'PRODUCTION_RESTORE' });
    const done = await api('post', `/api/v1/platform/backups/restore-jobs/${preview.body.id}/confirm`).send({ confirmed: true });
    expect(done.status).toBe(201);
    expect(done.body.restored.protectedOrders).toBe(1);
    const saved = await prisma.runAsPlatform(tx => tx.syncedOrder.findUniqueOrThrow({ where: { id: originalOrderId }, include: { paymentEntries: true } }));
    expect(saved.paymentStatus).toBe('PARTIALLY_REFUNDED');
    expect(saved.paymentEntries).toHaveLength(2);
  });

  it('refuses to recreate settled financial history from a legacy snapshot with no ledger evidence', async () => {
    const svc = app.get(BackupsService);
    const backup = await svc.createBackup(restaurantId, { version: 1, syncedOrders: [{ id: `unsupported-${stamp}`, externalOrderId: `unsupported-${stamp}`, orderType: 'TAKEAWAY', status: 'COMPLETED', paymentStatus: 'SUCCESS', subtotal: 100, taxAmount: 0, totalAmount: 100, items: [] }] }, { method: 'MANUAL' });
    const preview = await api('post', `/api/v1/platform/backups/${backup.id}/preview-restore`).send({ targetType: 'PRODUCTION_RESTORE' });
    const result = await api('post', `/api/v1/platform/backups/restore-jobs/${preview.body.id}/confirm`).send({ confirmed: true });
    expect(result.status).toBe(409);
    expect(result.body.message).toMatch(/collection evidence/);
    expect(await prisma.runAsPlatform(tx => tx.syncedOrder.count({ where: { restaurantId, externalOrderId: `unsupported-${stamp}` } }))).toBe(0);
  });

  it('does not roll back customer, cash, staff or stock balances through operational entity restore', async () => {
    const svc = app.get(BackupsService);
    const kinds = ['CUSTOMER', 'STAFF_USER', 'SHIFT', 'CASH_MOVEMENT', 'PAYMENT_TRANSACTION', 'INVENTORY_ITEM'];
    const entities = kinds.map(entityType => ({ entityType, externalId: `protected-${entityType}-${stamp}`, payload: { balance: 0 } }));
    await prisma.runAsPlatform(tx => tx.syncedEntity.createMany({ data: entities.map(entity => ({ ...entity, restaurantId, payload: { balance: 100 } })) }));
    const backup = await svc.createBackup(restaurantId, { version: 2, syncedEntities: entities }, { method: 'MANUAL' });
    const preview = await api('post', `/api/v1/platform/backups/${backup.id}/preview-restore`).send({ targetType: 'PRODUCTION_RESTORE' });
    expect(preview.body.previewSummary).toMatchObject({ willRestore: { syncedEntities: 0 }, protectedEntities: kinds.length });
    const result = await api('post', `/api/v1/platform/backups/restore-jobs/${preview.body.id}/confirm`).send({ confirmed: true });
    expect(result.status).toBe(201);
    expect(result.body.restored.protectedEntities).toBe(kinds.length);
    const saved = await prisma.runAsPlatform(tx => tx.syncedEntity.findMany({ where: { restaurantId, externalId: { in: entities.map(entity => entity.externalId) } } }));
    expect(saved).toHaveLength(kinds.length);
    expect(saved.every(entity => (entity.payload as { balance: number }).balance === 100)).toBe(true);
  });

  it('does not trust invented financial entries in uploaded JSON even when storage encrypted the upload', async () => {
    const id = `forged-upload-${stamp}`;
    const forged = { version: 2, restaurant: { id: restaurantId }, serverRecoverySignature: 'a'.repeat(64),
      syncedOrders: [{ id, externalOrderId: id, orderType: 'TAKEAWAY', status: 'COMPLETED', paymentStatus: 'SUCCESS', items: [], subtotal: 10000, taxAmount: 0, totalAmount: 10000 }],
      orderPaymentEntries: [{ restaurantId, orderId: id, kind: 'COLLECTION', amount: 10000, method: 'CASH', reference: id }]
    };
    const backup = await app.get(BackupsService).createBackup(restaurantId, forged, { method: 'MANUAL' });
    const preview = await api('post', `/api/v1/platform/backups/${backup.id}/preview-restore`).send({ targetType: 'PRODUCTION_RESTORE' });
    const result = await api('post', `/api/v1/platform/backups/restore-jobs/${preview.body.id}/confirm`).send({ confirmed: true });
    expect(result.status).toBe(409);
    expect(result.body.message).toMatch(/authenticated server snapshot/);
    expect(await prisma.runAsPlatform(tx => tx.syncedOrder.count({ where: { restaurantId, externalOrderId: id } }))).toBe(0);
  });

  it('refuses to restore a backup that fails verification', async () => {
    const [row] = await rows();
    const file = filesOnDisk().find((f) => f.endsWith(row.storageKey.split('/').pop()!))!;
    const original = readFileSync(file);
    require('fs').writeFileSync(file, Buffer.concat([original.subarray(0, 40), Buffer.from('tampered'), original.subarray(48)]));
    const res = await api('post', `/api/v1/platform/backups/${row.id}/preview-restore`).send({ targetType: 'PRODUCTION_RESTORE' });
    require('fs').writeFileSync(file, original);
    expect(res.status).toBe(409);
  });

  it('uses the stored menu scope even when confirmation requests full recovery',async()=>{
    const snap = await app.get(BackupsService).triggerForRestaurant(restaurantId);
    const preview=await api('post','/api/v1/platform/backups/'+snap.id+'/preview-restore').send({scope:'MENU'}).expect(201);
    const confirmed=await api('post','/api/v1/platform/backups/restore-jobs/'+preview.body.id+'/confirm').send({confirmed:true,scope:'FULL'}).expect(201);
    expect(confirmed.body.restored.syncedOrders).toBe(0);
    expect(confirmed.body.restored.syncedEntities).toBeGreaterThan(0);
  });

  it('honours overrides, keeps hourly and monthly periods independent and filters history',async()=>{
    const svc=app.get(BackupsService);
    const endpoint='/api/v1/platform/backups/schedule/'+restaurantId;
    const policy={hour:4,weekday:1,hourly:false,monthly:true};
    await api('post',endpoint).send({policy:{...policy,hour:25}}).expect(400);
    await api('post',endpoint).send({policy}).expect(201);
    try {
      await svc.snapshotHourlyRestaurants();
      await svc.snapshotMonthlyRestaurants();
      await svc.snapshotMonthlyRestaurants();
      expect((await rows()).filter(b=>b.cadence==='HOURLY')).toHaveLength(0);
      const month=(await rows()).filter(b=>b.cadence==='MONTHLY');
      expect(month).toHaveLength(1);
      expect(month[0].retentionDays).toBe(365);
      const history=await api('get','/api/v1/platform/backups?cadence=MONTHLY&restaurantId='+restaurantId).expect(200);
      expect(history.body.backups.map((b:any)=>b.id)).toEqual([month[0].id]);
    }finally{await api('post',endpoint).send({policy:null}).expect(201)}
  });

  it('verifies pre-change business snapshots without letting them replace the daily copy',async()=>{
    const svc=app.get(BackupsService);
    const user=await prisma.runAsPlatform(tx=>tx.user.findFirstOrThrow({where:{restaurantId,role:'OWNER'}}));
    const before=(await svc.health()).find(r=>r.id===restaurantId)?.last;
    const saved=await svc.createFromTenant(user,{menuItems:[{name:'Before'}]},true);
    expect(saved).toMatchObject({sourceKind:'BEFORE_CHANGE',verificationStatus:'VERIFIED'});
    expect((await svc.health()).find(r=>r.id===restaurantId)?.last).toEqual(before);
  });

  it('requires a verified final snapshot before deletion and records its expiry',async()=>{
    const endpoint='/api/v1/restaurants/'+otherRestaurantId+'/delete';
    const storage=app.get(BackupStorageService);
    vi.spyOn(storage,'downloadRaw').mockRejectedValueOnce(new Error('offline'));
    await auth(request(app.getHttpServer()).patch(endpoint)).send({reason:'Backup test'}).expect(409);
    await auth(request(app.getHttpServer()).patch(endpoint)).send({reason:'Backup test'}).expect(200);
    const health=await api('get','/api/v1/platform/backups/health').expect(200);
    const row=health.body.find((r:any)=>r.id===otherRestaurantId);
    expect(row.finalVerified).toBe(true);
    expect(row.finalId).toBeTruthy();
    expect(Date.parse(row.expires)).toBeGreaterThan(Date.now());
  });
});
