import { nextSyncSequence } from '../../common/sync-sequence';
import { RealtimeBus } from '../../common/realtime/realtime-bus';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { gunzipSync } from 'zlib';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, NotImplementedException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Device, PlatformUser, Prisma, User } from '@prisma/client';
import { pageOf, parsePaging } from '../../common/paging';
import { ts } from '../../common/sql';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { BackupStorageService } from './backup-storage.service';
import { buildBackupPdfBuffer } from './backup-pdf.util';
import { COLLECTED_ORDER_STATUSES, paymentBalance } from '../payments/order-payment-ledger';

// Operational snapshots cannot roll these balances/identities back independently of the
// authoritative financial, stock, authentication and gateway recovery sets.
const COMPLETE_RECOVERY_ENTITY_TYPES = new Set(['CUSTOMER', 'STAFF_USER', 'SHIFT', 'CASH_MOVEMENT', 'PAYMENT_TRANSACTION', 'INVENTORY_ITEM', 'OPS_STAFF_TRANSFER']);

@Injectable()
export class BackupsService {
  private readonly logger = new Logger(BackupsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: BackupStorageService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly realtime: RealtimeBus
  ) {}

  /** Some storage always works now (the server's disk when there is no S3 bucket), so this is always true. */
  get storageConfigured(): boolean {
    return true;
  }

  storageHealth() {
    return this.storage.checkHealth();
  }

  /**
   * A real, versioned export of one restaurant's cloud-side data (BUG-072). Secrets are excluded by
   * selecting fields explicitly: password hashes, invitation tokens and device credentials never
   * leave the database. Terminal-local data (menu, staff PINs, ...) reaches the cloud only through
   * sync, so the synced entities and orders are exported too.
   */
  private async buildRestaurantSnapshot(restaurantId: string, triggeredBy: string) {
    const data = await this.prisma.runAsPlatform(async (tx) => ({
      restaurant: await tx.restaurant.findUnique({ where: { id: restaurantId } }),
      branches: await tx.branch.findMany({ where: { restaurantId } }),
      users: await tx.user.findMany({
        where: { restaurantId },
        select: { id: true, branchId: true, email: true, phone: true, fullName: true, role: true, status: true, invitedAt: true, activatedAt: true, createdAt: true }
      }),
      devices: await tx.device.findMany({
        where: { restaurantId },
        select: { id: true, branchId: true, type: true, name: true, appVersion: true, status: true, lastSeenAt: true, lastSyncAt: true, activatedAt: true, createdAt: true }
      }),
      subscriptions: await tx.subscription.findMany({ where: { restaurantId }, include: { plan: { select: { id: true, name: true, tier: true } } } }),
      applicationEntitlements: await tx.applicationEntitlement.findMany({ where: { restaurantId } }),
      syncedEntities: await tx.syncedEntity.findMany({ where: { restaurantId } }),
      syncedOrders: await tx.syncedOrder.findMany({ where: { restaurantId } }),
      orderPaymentEntries: await tx.orderPaymentEntry.findMany({ where: { restaurantId } })
    }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    if (!data.restaurant) throw new NotFoundException('Restaurant not found');

    const counts = Object.fromEntries(
      Object.entries(data).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as unknown[]).length])
    );
    const snapshot = { version: 2, recoveryScope: 'OPERATIONAL_SNAPSHOT', generatedAt: new Date().toISOString(), triggeredBy, counts, ...data };
    return { ...snapshot, serverRecoverySignature: this.snapshotSignature(snapshot) };
  }

  /** Tenant-uploaded JSON is not proof that a collection occurred. Seal only server exports,
   * using a domain-separated signing key, so a forged upload cannot mint confirmed entries
   * merely because the storage service encrypted it. Existing encryption identities stay intact. */
  private snapshotSignature(snapshot: unknown): string | null {
    const secret = this.config.get<string>('BACKUP_ENCRYPTION_KEY_B64') || this.config.get<string>('JWT_ACCESS_SECRET');
    if (!secret) return null;
    const key = createHmac('sha256', secret).update('jamanvaar-operational-snapshot-signing-v1').digest();
    return createHmac('sha256', key).update(JSON.stringify(snapshot)).digest('hex');
  }

  private trustedFinancialSnapshot(parsed: unknown, restaurantId: string): boolean {
    if (!parsed || typeof parsed !== 'object') return false;
    const { serverRecoverySignature, ...snapshot } = parsed as Record<string, unknown>;
    if (typeof serverRecoverySignature !== 'string' || !/^[a-f0-9]{64}$/.test(serverRecoverySignature) ||
        !snapshot.restaurant || (snapshot.restaurant as { id?: string }).id !== restaurantId) return false;
    const expected = this.snapshotSignature(snapshot);
    return expected !== null && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(serverRecoverySignature, 'hex'));
  }

  /**
   * Downloads the stored object and checks it for real: the bytes must hash to the recorded
   * checksum and must decompress to valid JSON. The database row alone proves nothing.
   */
  private async inspectStoredBackup(backup: { storageKey: string; checksumSha256: string }) {
    let raw: Buffer;
    try {
      raw = await this.storage.downloadRaw(backup.storageKey);
    } catch {
      return { ok: false as const, note: 'The stored backup file could not be found or read from storage (missing object).' };
    }
    const actual = createHash('sha256').update(raw).digest('hex');
    if (actual !== backup.checksumSha256) {
      return { ok: false as const, note: 'Checksum mismatch: the stored file no longer matches what was recorded when it was created.' };
    }
    try {
      return { ok: true as const, parsed: JSON.parse(this.storage.plainFromRaw(raw)) as unknown };
    } catch {
      return { ok: false as const, note: 'The stored file has the right checksum but could not be decrypted, decompressed or parsed.' };
    }
  }

  /**
   * What a cloud restore can really do (BUG-073): put the synced menu/entities and orders back into the
   * cloud, from where the restaurant's terminals pull them. Staff accounts, devices, subscriptions and the
   * restaurant record are deliberately not overwritten. A backup uploaded from a terminal (an arbitrary
   * local database) has no such lists and can only be imported in Restaurant Admin.
   */
  private restorePlan(parsed: unknown) {
    const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
    const entities = Array.isArray(obj.syncedEntities) ? obj.syncedEntities.length : null;
    const protectedEntities = Array.isArray(obj.syncedEntities) ? obj.syncedEntities.filter(entity =>
      entity && typeof entity === 'object' && COMPLETE_RECOVERY_ENTITY_TYPES.has(String(entity.entityType))).length : 0;
    const orders = Array.isArray(obj.syncedOrders) ? obj.syncedOrders.length : null;
    const restorableInCloud = entities !== null || orders !== null;
    return {
      restorableInCloud,
      willRestore: restorableInCloud ? { syncedEntities: (entities ?? 0) - protectedEntities, syncedOrders: orders ?? 0 } : null,
      protectedEntities,
      recoveryScope: 'OPERATIONAL_SNAPSHOT',
      settledOrderPolicy: 'PRESERVE_EXISTING_REQUIRE_LEDGER_FOR_RECREATION',
      notRestored: restorableInCloud
        ? ['Staff accounts and PINs', 'Devices and activation keys', 'Subscription and billing', 'The restaurant record', 'Gateway attempts and provider refund records', 'Customer loyalty balances, cash shifts and stock balances', 'Inventory movement ledger', 'Uploaded assets and encryption keys', 'Complete disaster recovery requires coordinated database, object and key recovery']
        : ['This backup came from a terminal, so the cloud cannot restore it. Download it and import it in Restaurant Admin, under Backup & Restore.']
    };
  }

  /** Record counts for the preview: the snapshot's own manifest, or the length of each top-level list. */
  private summarizePayload(parsed: unknown): Record<string, number> {
    if (!parsed || typeof parsed !== 'object') return {};
    const obj = parsed as Record<string, unknown>;
    if (obj.counts && typeof obj.counts === 'object') return obj.counts as Record<string, number>;
    return Object.fromEntries(Object.entries(obj).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as unknown[]).length]));
  }

  /**
   * The one place a Backup row is created. Uploads first, records second —
   * a storage failure throws before anything is written, so a Backup row
   * existing always means the object genuinely landed in the bucket.
   */
  async createBackup(
    restaurantId: string,
    payload: unknown,
    opts: { method: 'MANUAL' | 'AUTOMATIC'; deviceId?: string; actorUserId?: string; cadence?: 'DAILY' | 'WEEKLY'; retentionDays?: number }
  ) {
    const jsonPayload = JSON.stringify(payload);
    let uploaded;
    try {
      uploaded = await this.storage.upload(restaurantId, jsonPayload);
    } catch (err) {
      // A failed attempt leaves a trace: without one the health cards can never show a problem (BUG-074).
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.runAsTenant(restaurantId, (tx) =>
        tx.backup.create({
          data: { restaurantId, deviceId: opts.deviceId, method: opts.method, cadence: opts.cadence, status: 'FAILED', sizeBytes: 0, storageKey: '', checksumSha256: '', errorMessage: message.slice(0, 500) }
        })
      );
      await this.audit.log({
        actorType: opts.deviceId ? 'SYSTEM' : 'TENANT', actorId: opts.actorUserId ?? opts.deviceId, restaurantId,
        action: 'BACKUP_FAILED', category: 'BACKUP', details: { method: opts.method, cadence: opts.cadence, error: message.slice(0, 300) }
      });
      throw new ServiceUnavailableException(`Backup could not be stored: ${message}`);
    }

    const backup = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.backup.create({
        data: {
          restaurantId,
          deviceId: opts.deviceId,
          method: opts.method,
          cadence: opts.cadence,
          status: 'COMPLETED',
          sizeBytes: uploaded.sizeBytes,
          storageKey: uploaded.storageKey,
          checksumSha256: uploaded.checksumSha256,
          encrypted: uploaded.encrypted,
          retentionDays: opts.retentionDays
        }
      })
    );

    await this.audit.log({
      actorType: opts.deviceId ? 'SYSTEM' : 'TENANT',
      actorId: opts.actorUserId ?? opts.deviceId,
      restaurantId,
      action: 'BACKUP_CREATED',
      category: 'BACKUP',
      details: { backupId: backup.id, sizeBytes: backup.sizeBytes, method: backup.method, cadence: backup.cadence }
    });

    if (opts.deviceId) {
      await this.prisma.runAsTenant(restaurantId, (tx) =>
        tx.device.update({ where: { id: opts.deviceId }, data: { lastBackupAt: new Date() } })
      );
    }

    // Never return storageKey/checksum to the client — those are internal
    // bucket details, not something a restaurant or device needs to see.
    return { id: backup.id, createdAt: backup.createdAt, sizeBytes: backup.sizeBytes, method: backup.method, cadence: backup.cadence };
  }

  async listForRestaurant(restaurantId: string) {
    return this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.backup.findMany({
        where: { restaurantId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          method: true,
          cadence: true,
          status: true,
          sizeBytes: true,
          createdAt: true,
          errorMessage: true,
          device: { select: { id: true, type: true } }
        }
      })
    );
  }

  /**
   * A direct pre-signed link when the object sits unencrypted in S3; otherwise the API's own file route
   * (`fileRoute`), which decrypts on the server and needs the caller's normal authentication.
   *
   * security-audit HIGH-03: downloading a backup hands out the restaurant's full data —
   * staff PIN hashes, every customer record, all synced orders. This used to be reachable
   * by any role holding the generic `ops:'read'` level (READ_ONLY, SUPPORT_ADMIN), the
   * same level as just listing backup metadata, and was never audited. The platform
   * controller now requires `ops:'write'` before calling this; every download (platform
   * or tenant-initiated) is logged here regardless of caller.
   */
  async getDownloadUrl(restaurantId: string, backupId: string, fileRoute: string, actor: { actorType: 'PLATFORM' | 'TENANT'; actorId: string }): Promise<string> {
    const backup = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.backup.findFirst({ where: { id: backupId, restaurantId } })
    );
    if (!backup) throw new NotFoundException('Backup not found');
    if (backup.status !== 'COMPLETED') throw new NotFoundException('This backup attempt failed, so there is no file to download');
    await this.audit.log({
      actorType: actor.actorType, actorId: actor.actorId, restaurantId,
      action: 'BACKUP_DOWNLOAD_URL_ISSUED', category: 'OPS', details: { backupId }
    });
    return (await this.storage.getSignedDownloadUrl(backup.storageKey, backup.encrypted)) ?? fileRoute;
  }

  /** The original JSON of a backup, decrypted and decompressed on the server. See getDownloadUrl's doc comment (HIGH-03). */
  async getFile(restaurantId: string, backupId: string, actor: { actorType: 'PLATFORM' | 'TENANT'; actorId: string }): Promise<{ body: string; filename: string }> {
    const backup = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.backup.findFirst({ where: { id: backupId, restaurantId } })
    );
    if (!backup || backup.status !== 'COMPLETED') throw new NotFoundException('Backup not found');
    let body: string;
    try {
      body = await this.storage.downloadAndDecompress(backup.storageKey);
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ConflictException('The stored backup could not be read (it is missing or has been altered)');
    }
    await this.audit.log({
      actorType: actor.actorType, actorId: actor.actorId, restaurantId,
      action: 'BACKUP_FILE_DOWNLOADED', category: 'OPS', details: { backupId }
    });
    return { body, filename: `jamanvaar-backup-${backup.createdAt.toISOString().slice(0, 10)}-${backup.id.slice(0, 8)}.json` };
  }

  /**
   * A full, readable PDF rendering of the same backup `getFile` returns — every record listed
   * (not just counts), for operators who want a human-readable archive copy. The JSON remains
   * the one Preview restore / Restore actually reads; this is read-only reporting alongside it.
   */
  async getPdf(restaurantId: string, backupId: string, actor: { actorType: 'PLATFORM' | 'TENANT'; actorId: string }): Promise<{ buffer: Buffer; filename: string }> {
    const backup = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.backup.findFirst({ where: { id: backupId, restaurantId }, include: { restaurant: { select: { name: true } } } })
    );
    if (!backup || backup.status !== 'COMPLETED') throw new NotFoundException('Backup not found');
    const inspected = await this.inspectStoredBackup(backup);
    if (!inspected.ok) throw new ConflictException(`This backup cannot be rendered: ${inspected.note}`);

    const buffer = await buildBackupPdfBuffer(inspected.parsed as Record<string, unknown>, {
      backupId: backup.id,
      restaurantName: backup.restaurant.name,
      createdAt: backup.createdAt,
      sizeBytes: backup.sizeBytes,
      method: backup.method
    });

    await this.audit.log({
      actorType: actor.actorType, actorId: actor.actorId, restaurantId,
      action: 'BACKUP_PDF_DOWNLOADED', category: 'OPS', details: { backupId }
    });
    return { buffer, filename: `jamanvaar-backup-${backup.createdAt.toISOString().slice(0, 10)}-${backup.id.slice(0, 8)}.pdf` };
  }

  async listAllForPlatform(query: { q?: string; status?: string; page?: unknown; pageSize?: unknown } = {}) {
    const paging = parsePaging(query);
    const q = query.q?.trim();
    const where: Prisma.BackupWhereInput = {
      ...(query.status === 'COMPLETED' || query.status === 'FAILED' ? { status: query.status } : {}),
      // Matches the restaurant name or the snapshot id — the frontend's own search box used to
      // match both, client-side, over whatever page was already loaded.
      ...(q ? { OR: [{ restaurant: { name: { contains: q, mode: 'insensitive' } } }, { id: { contains: q, mode: 'insensitive' } }] } : {})
    };
    const window: { skip?: number; take: number } = paging.paged ? { skip: paging.skip, take: paging.take } : { take: 100 };
    // Backup is under forced row-level security: outside a context wrapper a non-superuser role sees no rows.
    const [backups, matching, totalCount, completedCount, failedCount, totalBytesAggregate, lastOk] = await this.prisma.runAsPlatform(async (tx) => [
      await tx.backup.findMany({
        where,
        include: {
          restaurant: { select: { id: true, name: true, city: true } },
          device: { select: { id: true, type: true } }
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: window.skip,
        take: window.take
      }),
      await tx.backup.count({ where }),
      await tx.backup.count(),
      await tx.backup.count({ where: { status: 'COMPLETED' } }),
      await tx.backup.count({ where: { status: 'FAILED' } }),
      await tx.backup.aggregate({ _sum: { sizeBytes: true } }),
      await tx.backup.findFirst({ where: { status: 'COMPLETED' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } })
    ] as const);

    const rows = backups.map((b) => ({
      id: b.id,
      restaurantId: b.restaurantId,
      restaurantName: b.restaurant.name,
      restaurantCity: b.restaurant.city,
      deviceId: b.deviceId,
      deviceType: b.device?.type ?? 'PLATFORM',
      method: b.method,
      cadence: b.cadence,
      status: b.status,
      sizeBytes: b.sizeBytes,
      encrypted: b.encrypted,
      verificationStatus: b.verificationStatus ?? 'UNVERIFIED',
      verifiedAt: b.verifiedAt,
      errorMessage: b.errorMessage,
      createdAt: b.createdAt
    }));
    const attempts = completedCount + failedCount;
    return {
      stats: {
        total: totalCount,
        completed: completedCount,
        failed: failedCount,
        // Success rate is completed over attempts, so it can finally drop below 100 (failures are recorded now).
        successRatePercent: attempts > 0 ? Math.round((completedCount / attempts) * 100) : null,
        totalBytes: totalBytesAggregate._sum.sizeBytes ?? 0,
        lastSuccessfulAt: lastOk?.createdAt ?? null,
        storageConfigured: this.storageConfigured,
        ...this.storage.describe()
      },
      backups: rows,
      ...(paging.paged ? pageOf(rows, matching, paging) : {})
    };
  }

  async triggerForRestaurant(restaurantId: string) {
    const snapshotPayload = await this.buildRestaurantSnapshot(restaurantId, 'SUPER_ADMIN_OPERATOR');
    return this.createBackup(restaurantId, snapshotPayload, { method: 'MANUAL' });
  }

  /**
   * Deletes backups past their own retention (30 days by default): the object first, then the row.
   * Run by the scheduler; safe to repeat. A failed object delete keeps the row so it is retried.
   */
  async applyRetention() {
    const expired = await this.prisma.runAsPlatform((tx) =>
      tx.$queryRaw<Array<{ id: string; storageKey: string }>>(Prisma.sql`
        SELECT id, "storageKey" FROM "Backup"
        WHERE "createdAt" < ${ts(new Date())} - ("retentionDays" * INTERVAL '1 day')
        LIMIT 500`)
    );
    const deletedIds: string[] = [];
    for (const b of expired) {
      try {
        await this.storage.delete(b.storageKey);
        deletedIds.push(b.id);
      } catch (err) {
        this.logger.warn(`Retention could not delete ${b.storageKey}: ${err instanceof Error ? err.message : err}`);
      }
    }
    if (deletedIds.length) await this.prisma.runAsPlatform((tx) => tx.backup.deleteMany({ where: { id: { in: deletedIds } } }));
    return { deleted: deletedIds.length };
  }

  /** Shared on/off switch for both automatic sweeps below. Off under test unless BACKUP_SCHEDULE is set to something other than "off". */
  private backupScheduleEnabled(): boolean {
    const mode = this.config.get<string>('BACKUP_SCHEDULE');
    return mode ? mode !== 'off' : this.config.get<string>('NODE_ENV') !== 'test';
  }

  /** The part both sweeps below share once they already have their own list of due restaurants: take the snapshot, tally the outcome. At most 50 restaurants per run (the caller's query), so one slow pass cannot pile up. */
  private async snapshotRestaurants(restaurantIds: Array<{ id: string }>, opts: { cadence: 'DAILY' | 'WEEKLY'; retentionDays?: number }) {
    let created = 0;
    let failed = 0;
    for (const r of restaurantIds) {
      try {
        await this.createBackup(r.id, await this.buildRestaurantSnapshot(r.id, 'SCHEDULE'), { method: 'AUTOMATIC', cadence: opts.cadence, retentionDays: opts.retentionDays });
        created++;
      } catch {
        failed++; // createBackup has already recorded the failure
      }
    }
    return { created, failed };
  }

  /**
   * Automatic snapshots (BUG-072/074): every active restaurant without a completed backup of ANY
   * kind in the last 24 hours gets one -- a recent WEEKLY or MANUAL backup counts too, so this
   * never takes a redundant daily snapshot minutes after either of those just ran.
   */
  async snapshotStaleRestaurants() {
    if (!this.backupScheduleEnabled()) return { created: 0, failed: 0, skipped: 'scheduled backups are off' };
    const cutoff = new Date(Date.now() - 24 * 3600_000);
    const stale = await this.prisma.runAsPlatform((tx) =>
      tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT r.id FROM "Restaurant" r
        WHERE r.status = 'ACTIVE' AND r."deletedAt" IS NULL
          AND NOT EXISTS (SELECT 1 FROM "Backup" b WHERE b."restaurantId" = r.id AND b.status = 'COMPLETED' AND b."createdAt" > ${ts(cutoff)})
        ORDER BY r."createdAt" ASC LIMIT 50`)
    );
    return this.snapshotRestaurants(stale, { cadence: 'DAILY' });
  }

  /**
   * A second, independent automatic sweep (same BACKUP_SCHEDULE on/off switch as the daily one):
   * every active restaurant without a completed WEEKLY-cadence backup in the last 7 days gets one,
   * kept for 90 days instead of the daily default of 30 -- a restaurant always has at least one
   * full archive reaching back further than the rolling daily window, even if every daily snapshot
   * in between has already expired. Deliberately not satisfied by a recent daily or manual backup
   * (unlike the daily sweep above): this is meant to be an independent, longer-horizon archive, not
   * just "skip if anything recent exists".
   */
  async snapshotWeeklyRestaurants() {
    if (!this.backupScheduleEnabled()) return { created: 0, failed: 0, skipped: 'scheduled backups are off' };
    const cutoff = new Date(Date.now() - 7 * 24 * 3600_000);
    const stale = await this.prisma.runAsPlatform((tx) =>
      tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT r.id FROM "Restaurant" r
        WHERE r.status = 'ACTIVE' AND r."deletedAt" IS NULL
          AND NOT EXISTS (SELECT 1 FROM "Backup" b WHERE b."restaurantId" = r.id AND b.status = 'COMPLETED' AND b.cadence = 'WEEKLY' AND b."createdAt" > ${ts(cutoff)})
        ORDER BY r."createdAt" ASC LIMIT 50`)
    );
    return this.snapshotRestaurants(stale, { cadence: 'WEEKLY', retentionDays: 90 });
  }

  async verifyBackup(backupId: string, actor: PlatformUser) {
    const backup = await this.prisma.runAsPlatform((tx) =>
      tx.backup.findUnique({ where: { id: backupId }, include: { restaurant: true } })
    );
    if (!backup) throw new NotFoundException('Backup not found');

    const inspected = await this.inspectStoredBackup(backup);
    const verificationStatus = inspected.ok ? 'VERIFIED' : 'CORRUPT';
    const verificationNote = inspected.ok ? 'Checksum matches and the file parses.' : inspected.note;

    const updated = await this.prisma.runAsPlatform((tx) =>
      tx.backup.update({
        where: { id: backupId },
        data: {
          verificationStatus,
          verifiedAt: new Date()
        }
      })
    );

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: backup.restaurantId,
      action: `BACKUP_VERIFY_${verificationStatus}`,
      category: 'BACKUP',
      details: { backupId, checksum: backup.checksumSha256, sizeBytes: backup.sizeBytes, note: verificationNote }
    });

    return { ...updated, verificationNote };
  }

  /**
   * Super Admin feature request: automated backup integrity checks. Every snapshot used to sit at
   * "UNVERIFIED" forever unless someone opened Backups & Recovery and clicked "Verify SHA256
   * checksum" on it by hand -- with 56+ snapshots in a normal fleet, that badge meant nothing
   * because almost nothing had ever actually been checked. This job runs the exact same checksum
   * inspection verifyBackup() does (same inspectStoredBackup helper, same VERIFIED/CORRUPT outcome
   * and audit trail) but on a schedule, with a SYSTEM actor instead of a clicking human, so
   * "UNVERIFIED" becomes a real, shrinking queue instead of the default resting state.
   */
  async verifyDueBackups() {
    const due = await this.prisma.runAsPlatform((tx) =>
      tx.backup.findMany({
        where: { status: 'COMPLETED', verificationStatus: 'UNVERIFIED' },
        orderBy: { createdAt: 'asc' },
        take: 50
      })
    );
    let verified = 0;
    let corrupt = 0;
    for (const backup of due) {
      const inspected = await this.inspectStoredBackup(backup);
      const verificationStatus = inspected.ok ? 'VERIFIED' : 'CORRUPT';
      await this.prisma.runAsPlatform((tx) =>
        tx.backup.update({ where: { id: backup.id }, data: { verificationStatus, verifiedAt: new Date() } })
      );
      await this.audit.log({
        actorType: 'SYSTEM',
        restaurantId: backup.restaurantId,
        action: `BACKUP_VERIFY_${verificationStatus}`,
        category: 'BACKUP',
        details: { backupId: backup.id, checksum: backup.checksumSha256, sizeBytes: backup.sizeBytes, note: inspected.ok ? 'Checksum matches and the file parses.' : inspected.note, automated: true }
      });
      if (inspected.ok) verified++;
      else corrupt++;
    }
    return { checked: due.length, verified, corrupt };
  }

  async previewRestore(backupId: string, targetType: 'STAGING_PREVIEW' | 'PRODUCTION_RESTORE', actor: PlatformUser) {
    const backup = await this.prisma.runAsPlatform((tx) =>
      tx.backup.findUnique({ where: { id: backupId }, include: { restaurant: true } })
    );
    if (!backup) throw new NotFoundException('Backup not found');

    const inspected = await this.inspectStoredBackup(backup);
    if (!inspected.ok) throw new ConflictException(`This backup cannot be restored: ${inspected.note}`);

    // `targetType` used to produce a label implying STAGING_PREVIEW runs against an isolated
    // sandbox — but executeRestore() has never branched on it: confirming either "preview" type
    // writes into the same real, live restaurant the same way. No isolated restore target exists
    // yet, so the label here must never claim one regardless of what was requested.
    const previewSummary = {
      restaurantId: backup.restaurantId,
      restaurantName: backup.restaurant.name,
      backupCreatedAt: backup.createdAt,
      backupSizeBytes: backup.sizeBytes,
      targetEnvironment: 'Live restaurant (cloud database) — there is no isolated preview environment; confirming this restores real, live data',
      counts: this.summarizePayload(inspected.parsed),
      ...this.restorePlan(inspected.parsed)
    };

    const job = await this.prisma.runAsPlatform((tx) =>
      tx.backupRestoreJob.create({
        data: {
          backupId,
          restaurantId: backup.restaurantId,
          targetType,
          status: 'PREVIEW_READY',
          previewSummary: previewSummary as any,
          initiatedById: actor.id
        }
      })
    );

    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: actor.id,
      restaurantId: backup.restaurantId,
      action: 'BACKUP_RESTORE_PREVIEW_GENERATED',
      category: 'BACKUP',
      details: { backupId, jobId: job.id, targetType }
    });

    return job;
  }

  /**
   * The actual writes a restore performs, against a live (or, from testRestore(), rolled-back)
   * tenant transaction. Extracted out of executeRestore() so testRestore() can run the exact
   * same logic instead of a second, divergent copy that could silently drift from what a real
   * restore does -- a "test" that doesn't exercise the real code path proves nothing.
   */
  private async applyRestoreWrites(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    data: { syncedEntities?: Array<Record<string, unknown>>; syncedOrders?: Array<Record<string, unknown>>; orderPaymentEntries?: Array<Record<string, unknown>> },
    trustedFinancialEvidence: boolean
  ) {
    for (const id of [...new Set((data.syncedOrders ?? []).map((o) => String(o.externalOrderId)))].sort()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'order:' + restaurantId + ':' + id}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'entity:' + restaurantId}))`;
    let syncedEntities = 0;
    let syncedOrders = 0;
    let protectedOrders = 0;
    let paymentEntries = 0;
    let protectedEntities = 0;
    for (const e of data.syncedEntities ?? []) {
      if (COMPLETE_RECOVERY_ENTITY_TYPES.has(String(e.entityType))) { protectedEntities++; continue; }
      await tx.syncedEntity.upsert({
        where: { restaurantId_entityType_externalId: { restaurantId, entityType: String(e.entityType), externalId: String(e.externalId) } },
        create: { restaurantId, entityType: String(e.entityType), externalId: String(e.externalId), payload: e.payload as Prisma.InputJsonValue, syncVersion: 1 },
        update: { payload: e.payload as Prisma.InputJsonValue, syncVersion: { increment: 1 } }
      });
      syncedEntities++;
    }
    for (const o of data.syncedOrders ?? []) {
      const externalOrderId = String(o.externalOrderId);
      const existing = await tx.syncedOrder.findUnique({ where: { restaurantId_externalOrderId: { restaurantId, externalOrderId } } });
      // An old snapshot must never reverse a newer collection/refund or delete its audit trail.
      if (existing && (COLLECTED_ORDER_STATUSES.has(existing.paymentStatus ?? '') || await tx.orderPaymentEntry.count({ where: { restaurantId, orderId: existing.id } }))) {
        protectedOrders++;
        continue;
      }
      const entries = (data.orderPaymentEntries ?? []).filter(entry => entry.orderId === o.id);
      if (entries.length && !trustedFinancialEvidence) {
        throw new ConflictException('Confirmed collection evidence can only be restored from an authenticated server snapshot for this restaurant');
      }
      if (entries.some(entry => entry.restaurantId !== restaurantId || !['COLLECTION', 'REFUND'].includes(String(entry.kind)) || !Number.isSafeInteger(entry.amount) || Number(entry.amount) <= 0)) {
        throw new ConflictException('Backup has invalid or cross-restaurant collection evidence');
      }
      const balance = paymentBalance(Number(o.totalAmount), entries.map(entry => ({ kind: String(entry.kind), amount: Number(entry.amount) })));
      if (COLLECTED_ORDER_STATUSES.has(String(o.paymentStatus)) && balance.outstandingPaise !== 0) {
        throw new ConflictException('This snapshot lacks confirmed collection evidence for a settled order. Use a complete database recovery; do not reconstruct financial history from a payment status alone');
      }
      if ((o.paymentStatus === 'PARTIALLY_REFUNDED' && (balance.refundedPaise <= 0 || balance.refundedPaise >= balance.totalPaise)) ||
          (o.paymentStatus === 'REFUNDED' && balance.refundedPaise !== balance.totalPaise)) {
        throw new ConflictException('Backup refund state does not match its confirmed refund evidence');
      }
      const originalMeta = o.meta && typeof o.meta === 'object' && !Array.isArray(o.meta) ? o.meta as Record<string, unknown> : {};
      if (entries.length && typeof originalMeta.refundAmountPaise === 'number' && originalMeta.refundAmountPaise !== balance.refundedPaise) {
        throw new ConflictException('Backup refund amount does not match its confirmed refund evidence');
      }
      if (o.branchId && !await tx.branch.findFirst({ where: { id: String(o.branchId), restaurantId } })) {
        throw new ConflictException('Restore the original branch before restoring its orders');
      }
      const device = o.deviceId ? await tx.device.findFirst({ where: { id: String(o.deviceId), restaurantId }, select: { id: true } }) : null;
      const fields = {
        seq: await nextSyncSequence(tx, restaurantId), orderType: String(o.orderType), status: String(o.status), tableId: (o.tableId as string) ?? null, tableLabel: (o.tableLabel as string) ?? null,
        items: o.items as Prisma.InputJsonValue, subtotal: Number(o.subtotal), taxAmount: Number(o.taxAmount), discountAmount: Number(o.discountAmount ?? 0),
        totalAmount: Number(o.totalAmount), notes: (o.notes as string) ?? null, paymentStatus: (o.paymentStatus as string) ?? null, paymentMethod: (o.paymentMethod as string) ?? null,
        meta: entries.length ? { ...originalMeta, refundAmountPaise: balance.refundedPaise, paymentAllocationSummary: { collectedPaise: balance.collectedPaise, outstandingPaise: balance.outstandingPaise } } as Prisma.InputJsonValue : (o.meta as Prisma.InputJsonValue) ?? undefined, branchId: (o.branchId as string) ?? null,
        source: typeof o.source === 'string' ? o.source : 'POS', publicOrderId: typeof o.publicOrderId === 'string' ? o.publicOrderId : null,
        qrCodeId: typeof o.qrCodeId === 'string' ? o.qrCodeId : null, menuVersion: typeof o.menuVersion === 'number' ? o.menuVersion : null,
        deviceId: device?.id ?? null, ...(typeof o.createdAt === 'string' ? { createdAt: new Date(o.createdAt) } : {})
      };
      const saved = await tx.syncedOrder.upsert({
        where: { restaurantId_externalOrderId: { restaurantId, externalOrderId: String(o.externalOrderId) } },
        create: { ...(typeof o.id === 'string' ? { id: o.id } : {}), restaurantId, externalOrderId, syncVersion: 1, ...fields },
        update: { ...fields, syncVersion: { increment: 1 } }
      });
      for (const entry of entries) {
        const reference = String(entry.reference);
        const prior = await tx.orderPaymentEntry.findUnique({ where: { reference } });
        if (prior) {
          if (prior.restaurantId !== restaurantId || prior.orderId !== saved.id || prior.kind !== entry.kind || prior.amount !== entry.amount) throw new ConflictException('Backup payment reference conflicts with live financial history');
          continue;
        }
        await tx.orderPaymentEntry.create({ data: {
          ...(typeof entry.id === 'string' ? { id: entry.id } : {}), restaurantId, branchId: saved.branchId, orderId: saved.id,
          kind: String(entry.kind), amount: Number(entry.amount), currency: typeof entry.currency === 'string' ? entry.currency : 'INR',
          method: String(entry.method), reference, actorId: typeof entry.actorId === 'string' ? entry.actorId : null,
          evidence: (entry.evidence as Prisma.InputJsonValue) ?? undefined,
          ...(typeof entry.createdAt === 'string' ? { createdAt: new Date(entry.createdAt) } : {})
        } });
        paymentEntries++;
      }
      syncedOrders++;
    }
    return { syncedEntities, syncedOrders, protectedOrders, paymentEntries, protectedEntities };
  }

  /**
   * "Tested restore": proves a backup would actually apply -- not just that its bytes are
   * intact (inspectStoredBackup already checked that) -- by running the exact same write logic
   * a real restore uses, inside a transaction that is always rolled back at the end, win or
   * lose. Nothing is ever kept: a constraint violation, a missing branch, a financial-integrity
   * check failing are all caught here, for real, against the live schema's current state,
   * without writing a single row that survives. Never requires `confirmed` the way
   * executeRestore does -- there is nothing here to confirm away.
   */
  async testRestore(backupId: string, actor: PlatformUser) {
    const backup = await this.prisma.runAsPlatform((tx) => tx.backup.findUnique({ where: { id: backupId }, include: { restaurant: true } }));
    if (!backup) throw new NotFoundException('Backup not found');

    const inspected = await this.inspectStoredBackup(backup);
    if (!inspected.ok) {
      await this.audit.log({ actorType: 'PLATFORM', actorId: actor.id, restaurantId: backup.restaurantId, action: 'BACKUP_RESTORE_TEST_FAILED', category: 'BACKUP', details: { backupId, stage: 'integrity', message: inspected.note } });
      return { ok: false, stage: 'integrity' as const, message: inspected.note };
    }
    const plan = this.restorePlan(inspected.parsed);
    if (!plan.restorableInCloud) {
      return { ok: false, stage: 'plan' as const, message: plan.notRestored[0] ?? 'This backup cannot be restored into the cloud database.' };
    }

    const data = inspected.parsed as { syncedEntities?: Array<Record<string, unknown>>; syncedOrders?: Array<Record<string, unknown>>; orderPaymentEntries?: Array<Record<string, unknown>> };
    const trustedFinancialEvidence = this.trustedFinancialSnapshot(inspected.parsed, backup.restaurantId);

    const ROLLBACK = Symbol('dry-run-rollback');
    let outcome: { syncedEntities: number; syncedOrders: number; protectedOrders: number; paymentEntries: number; protectedEntities: number } | undefined;
    try {
      await this.prisma.runAsTenant(backup.restaurantId, async (tx) => {
        outcome = await this.applyRestoreWrites(tx, backup.restaurantId, data, trustedFinancialEvidence);
        // Every write above is real and already executed against this transaction -- throwing
        // here is what makes Prisma roll all of it back instead of committing it.
        throw ROLLBACK;
      });
    } catch (err) {
      if (err !== ROLLBACK) {
        await this.audit.log({ actorType: 'PLATFORM', actorId: actor.id, restaurantId: backup.restaurantId, action: 'BACKUP_RESTORE_TEST_FAILED', category: 'BACKUP', details: { backupId, stage: 'apply', message: err instanceof Error ? err.message : String(err) } });
        return { ok: false, stage: 'apply' as const, message: err instanceof Error ? err.message : 'The restore would fail.' };
      }
    }

    await this.audit.log({ actorType: 'PLATFORM', actorId: actor.id, restaurantId: backup.restaurantId, action: 'BACKUP_RESTORE_TEST_PASSED', category: 'BACKUP', details: { backupId, wouldRestore: outcome } });
    return { ok: true as const, wouldRestore: outcome };
  }

  async executeRestore(jobId: string, confirmed: boolean, actor: PlatformUser) {
    if (!confirmed) throw new BadRequestException('Restore must be explicitly confirmed');

    const job = await this.prisma.runAsPlatform((tx) =>
      tx.backupRestoreJob.findUnique({ where: { id: jobId }, include: { backup: true } })
    );
    if (!job) throw new NotFoundException('Restore job not found');
    if (job.status !== 'PREVIEW_READY') throw new ConflictException(`This restore job is already ${job.status.toLowerCase()}.`);

    const inspected = await this.inspectStoredBackup(job.backup);
    if (!inspected.ok) throw new ConflictException(`This backup cannot be restored: ${inspected.note}`);
    const plan = this.restorePlan(inspected.parsed);
    if (!plan.restorableInCloud) {
      await this.audit.log({
        actorType: 'PLATFORM', actorId: actor.id, restaurantId: job.restaurantId, action: 'BACKUP_RESTORE_REFUSED', category: 'BACKUP',
        details: { jobId, backupId: job.backupId, reason: 'backup came from a terminal' }
      });
      throw new NotImplementedException(plan.notRestored[0]);
    }

    // Claim the job first, so two confirmations cannot both restore.
    const claimed = await this.prisma.runAsPlatform((tx) =>
      tx.backupRestoreJob.updateMany({ where: { id: jobId, status: 'PREVIEW_READY' }, data: { status: 'RESTORING', confirmedAt: new Date() } })
    );
    if (claimed.count === 0) throw new ConflictException('This restore job is already being handled.');

    try {
      // A REAL safety snapshot of what is there now, so the restore can itself be undone.
      const safety = await this.triggerForRestaurant(job.restaurantId);
      const data = inspected.parsed as { syncedEntities?: Array<Record<string, unknown>>; syncedOrders?: Array<Record<string, unknown>>; orderPaymentEntries?: Array<Record<string, unknown>> };
      const trustedFinancialEvidence = this.trustedFinancialSnapshot(inspected.parsed, job.restaurantId);

      const restored = await this.prisma.runAsTenant(job.restaurantId, (tx) => this.applyRestoreWrites(tx, job.restaurantId, data, trustedFinancialEvidence));

      const updated = await this.prisma.runAsPlatform((tx) =>
        tx.backupRestoreJob.update({
          where: { id: jobId },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            previewSummary: { ...((job.previewSummary as object) ?? {}), restored, safetyBackupId: safety.id } as Prisma.InputJsonValue
          }
        })
      );
      await this.audit.log({
        actorType: 'PLATFORM', actorId: actor.id, restaurantId: job.restaurantId, action: 'BACKUP_RESTORE_EXECUTED', category: 'BACKUP',
        details: { jobId, backupId: job.backupId, restored, safetyBackupId: safety.id }
      });
      for (const kind of ['orders', 'entities', 'menu'] as const) this.realtime.publish({ restaurantId: job.restaurantId, branchId: null, kind });
      return { ...updated, restored, safetyBackupId: safety.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.runAsPlatform((tx) =>
        tx.backupRestoreJob.update({ where: { id: jobId }, data: { status: 'FAILED', errorMessage: message.slice(0, 500), completedAt: new Date() } })
      );
      throw err;
    }
  }

  async createFromTenant(user: User, payload: unknown) {
    return this.createBackup(user.restaurantId, payload, { method: 'MANUAL', actorUserId: user.id });
  }

  async createFromDevice(device: Device, payload: unknown) {
    return this.createBackup(device.restaurantId, payload, { method: 'AUTOMATIC', deviceId: device.id });
  }
}
