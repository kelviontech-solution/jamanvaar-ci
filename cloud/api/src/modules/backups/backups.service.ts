import { defaults, policySchema, policyPrefix, retention, windows, type Policy } from './backup-schedule';
import type { BackupCadence } from '@prisma/client';
import { snapshotView } from './snapshot-view';
import { csv, differences, reportRows, selectScope } from './backup-reports';
import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
type ExportLine = { id: string; name: string; backupId: string; status: string; reason: string; filename: string };
type ExportJob = {
  id: string;
  owner: string;
  path: string;
  state: string;
  total: number;
  lines: ExportLine[];
  expiresAt: number;
};
import { nextSyncSequence } from '../../common/sync-sequence';
import { RealtimeBus } from '../../common/realtime/realtime-bus';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { gunzipSync } from 'zlib';
import archiver from 'archiver';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  NotImplementedException,
  OnApplicationBootstrap,
  ServiceUnavailableException
} from '@nestjs/common';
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
const COMPLETE_RECOVERY_ENTITY_TYPES = new Set([
  'CUSTOMER',
  'STAFF_USER',
  'SHIFT',
  'CASH_MOVEMENT',
  'PAYMENT_TRANSACTION',
  'INVENTORY_ITEM',
  'OPS_STAFF_TRANSFER'
]);

@Injectable()
export class BackupsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BackupsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: BackupStorageService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly realtime: RealtimeBus
  ) {}

  /** ZIP exports hold readable reports and are normally removed after 15 minutes by a timer, which a crash or restart cancels. */
  async onApplicationBootstrap() {
    await this.removeOrphanExports().catch((err) => this.logger.warn(`Could not clear old ZIP exports: ${err instanceof Error ? err.message : err}`));
  }

  async removeOrphanExports(dir = tmpdir(), olderThanMs = 60 * 60000) {
    let removed = 0;
    for (const name of await fs.readdir(dir)) {
      if (!/^jamanvaar-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.zip$/.test(name)) continue;
      const file = join(dir, name);
      if (Date.now() - (await fs.stat(file)).mtimeMs < olderThanMs) continue;
      await fs.unlink(file);
      removed++;
    }
    return removed;
  }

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
    const data = await this.prisma.runAsPlatform(
      async (tx) => ({
        restaurant: await tx.restaurant.findUnique({ where: { id: restaurantId } }),
        branches: await tx.branch.findMany({ where: { restaurantId } }),
        users: await tx.user.findMany({
          where: { restaurantId },
          select: {
            id: true,
            branchId: true,
            email: true,
            phone: true,
            fullName: true,
            role: true,
            status: true,
            invitedAt: true,
            activatedAt: true,
            createdAt: true
          }
        }),
        devices: await tx.device.findMany({
          where: { restaurantId },
          select: {
            id: true,
            branchId: true,
            type: true,
            name: true,
            appVersion: true,
            status: true,
            lastSeenAt: true,
            lastSyncAt: true,
            activatedAt: true,
            createdAt: true
          }
        }),
        subscriptions: await tx.subscription.findMany({
          where: { restaurantId },
          include: { plan: { select: { id: true, name: true, tier: true } } }
        }),
        applicationEntitlements: await tx.applicationEntitlement.findMany({ where: { restaurantId } }),
        syncedEntities: await tx.syncedEntity.findMany({ where: { restaurantId } }),
        syncedOrders: await tx.syncedOrder.findMany({ where: { restaurantId } }),
        orderPaymentEntries: await tx.orderPaymentEntry.findMany({ where: { restaurantId } })
      }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    if (!data.restaurant) throw new NotFoundException('Restaurant not found');

    const counts = Object.fromEntries(
      Object.entries(data)
        .filter(([, v]) => Array.isArray(v))
        .map(([k, v]) => [k, (v as unknown[]).length])
    );
    for(const type of ['CUSTOMER','INVENTORY_ITEM','MENU_ITEM','CUSTOMER_CREDIT_PAYMENT']){
      counts[type]=data.syncedEntities.filter(e=>e.entityType===type).length;
    }
    const snapshot = {
      version: 2,
      recoveryScope: 'OPERATIONAL_SNAPSHOT',
      generatedAt: new Date().toISOString(),
      triggeredBy,
      counts,
      ...data
    };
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
    if (
      typeof serverRecoverySignature !== 'string' ||
      !/^[a-f0-9]{64}$/.test(serverRecoverySignature) ||
      !snapshot.restaurant ||
      (snapshot.restaurant as { id?: string }).id !== restaurantId
    )
      return false;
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
      return {
        ok: false as const,
        note: 'Checksum mismatch: the stored file no longer matches what was recorded when it was created.'
      };
    }
    try {
      const parsed=JSON.parse(this.storage.plainFromRaw(raw));
      if(parsed?.recoveryScope==='OPERATIONAL_SNAPSHOT' && parsed.counts){
        for(const name of ['syncedEntities','syncedOrders','users','branches','devices','subscriptions']){
          if(parsed.counts[name]!==undefined && (!Array.isArray(parsed[name]) || parsed[name].length!==parsed.counts[name]))
            return {ok:false as const,note:'Backup record count mismatch in '+name};
        }
        for(const type of ['CUSTOMER','MENU_ITEM','INVENTORY_ITEM','CUSTOMER_CREDIT_PAYMENT']){
          if(parsed.counts[type]!==undefined && parsed.syncedEntities?.filter((row:{entityType:string})=>row.entityType===type).length!==parsed.counts[type])
            return {ok:false as const,note:'Backup record count mismatch in '+type};
        }
      }
      return { ok: true as const, raw, parsed:parsed as unknown };
    } catch {
      return {
        ok: false as const,
        note: 'The stored file has the right checksum but could not be decrypted, decompressed or parsed.'
      };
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
    const protectedEntities = Array.isArray(obj.syncedEntities)
      ? obj.syncedEntities.filter(
          (entity) => entity && typeof entity === 'object' && COMPLETE_RECOVERY_ENTITY_TYPES.has(String(entity.entityType))
        ).length
      : 0;
    const orders = Array.isArray(obj.syncedOrders) ? obj.syncedOrders.length : null;
    const restorableInCloud = entities !== null || orders !== null;
    return {
      restorableInCloud,
      willRestore: restorableInCloud ? { syncedEntities: (entities ?? 0) - protectedEntities, syncedOrders: orders ?? 0 } : null,
      protectedEntities,
      recoveryScope: 'OPERATIONAL_SNAPSHOT',
      settledOrderPolicy: 'PRESERVE_EXISTING_REQUIRE_LEDGER_FOR_RECREATION',
      notRestored: restorableInCloud
        ? [
            'Staff accounts and PINs',
            'Devices and activation keys',
            'Subscription and billing',
            'The restaurant record',
            'Gateway attempts and provider refund records',
            'Customer loyalty balances, cash shifts and stock balances',
            'Inventory movement ledger',
            'Uploaded assets and encryption keys',
            'Complete disaster recovery requires coordinated database, object and key recovery'
          ]
        : [
            'This backup came from a terminal, so the cloud cannot restore it. Download it and import it in Restaurant Admin, under Backup & Restore.'
          ]
    };
  }

  /** Record counts for the preview: the snapshot's own manifest, or the length of each top-level list. */
  private summarizePayload(parsed: unknown): Record<string, number> {
    if (!parsed || typeof parsed !== 'object') return {};
    const obj = parsed as Record<string, unknown>;
    if (obj.counts && typeof obj.counts === 'object') return obj.counts as Record<string, number>;
    return Object.fromEntries(
      Object.entries(obj)
        .filter(([, v]) => Array.isArray(v))
        .map(([k, v]) => [k, (v as unknown[]).length])
    );
  }

  /**
   * The one place a Backup row is created. Uploads first, records second —
   * a storage failure throws before anything is written, so a Backup row
   * existing always means the object genuinely landed in the bucket.
   */
  async createBackup(
    restaurantId: string,
    payload: unknown,
    opts: {
      method: 'MANUAL' | 'AUTOMATIC';
      deviceId?: string;
      actorUserId?: string;
      cadence?: BackupCadence;
      periodKey?: string;
      sourceKind?: string;
      retentionDays?: number;
    }
  ) {
    const sourceKind = opts.sourceKind ?? (opts.deviceId ? 'DEVICE' : opts.actorUserId ? 'TENANT' : 'CLOUD');
    const jsonPayload = JSON.stringify(payload);
    const cloudCounts = !opts.deviceId && !opts.actorUserId ? this.summarizePayload(payload) : undefined;
    let uploaded;
    try {
      uploaded = await this.storage.upload(restaurantId, jsonPayload);
    } catch (err) {
      // A failed attempt leaves a trace: without one the health cards can never show a problem (BUG-074).
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.runAsTenant(restaurantId, (tx) =>
        tx.backup.create({
          data: {
            restaurantId,
            deviceId: opts.deviceId,
            sourceKind,
            method: opts.method,
            cadence: opts.cadence,
            status: 'FAILED',
            sizeBytes: 0,
            storageKey: '',
            checksumSha256: '',
            errorMessage: message.slice(0, 500)
          }
        })
      );
      await this.audit.log({
        actorType: opts.deviceId ? 'SYSTEM' : 'TENANT',
        actorId: opts.actorUserId ?? opts.deviceId,
        restaurantId,
        action: 'BACKUP_FAILED',
        category: 'BACKUP',
        details: { method: opts.method, cadence: opts.cadence, error: message.slice(0, 300) }
      });
      throw new ServiceUnavailableException(`Backup could not be stored: ${message}`);
    }

    const backup = await this.prisma
      .runAsTenant(restaurantId, (tx) =>
        tx.backup.create({
          data: {
            restaurantId,
            deviceId: opts.deviceId,
            sourceKind,
            method: opts.method,
            cadence: opts.cadence,
            periodKey: opts.periodKey,
            status: 'COMPLETED',
            sizeBytes: uploaded.sizeBytes,
            storageKey: uploaded.storageKey,
            checksumSha256: uploaded.checksumSha256,
            encrypted: uploaded.encrypted,
            retentionDays: opts.retentionDays
          }
        })
      )
      .catch(async (error) => {
        if (opts.periodKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          const prior = await this.prisma.runAsTenant(restaurantId, (tx) =>
            tx.backup.findFirst({ where: { restaurantId, periodKey: opts.periodKey } })
          );
          if (prior) {
            if (prior.storageKey !== uploaded.storageKey) await this.storage.delete(uploaded.storageKey).catch(() => undefined);
            return prior;
          }
        }
        throw error;
      });

    await this.audit.log({
      actorType: opts.deviceId ? 'SYSTEM' : 'TENANT',
      actorId: opts.actorUserId ?? opts.deviceId,
      restaurantId,
      action: 'BACKUP_CREATED',
      category: 'BACKUP',
      details: { backupId: backup.id, sizeBytes: backup.sizeBytes, method: backup.method, cadence: backup.cadence, cloudCounts }
    });

    // Keep frequent uploads out of the periodic verification backlog.
    if (opts.method === 'AUTOMATIC' || sourceKind === 'BEFORE_CHANGE') {
      const checked = await this.inspectStoredBackup(backup);
      backup.verificationStatus = checked.ok ? 'VERIFIED' : 'CORRUPT';
      await this.prisma.runAsTenant(restaurantId, (tx) =>
        tx.backup.update({
          where: { id: backup.id },
          data: { verificationStatus: backup.verificationStatus, verifiedAt: new Date() }
        })
      );
      if (!checked.ok) {
        await this.audit.log({
          actorType: 'SYSTEM',
          restaurantId,
          action: 'BACKUP_VERIFY_CORRUPT',
          category: 'BACKUP',
          details: { backupId: backup.id, note: checked.note }
        });
        throw new ServiceUnavailableException('Backup verification failed. A new copy is required.');
      }
    }
    if (opts.deviceId) {
      await this.prisma.runAsTenant(restaurantId, (tx) =>
        tx.device.update({ where: { id: opts.deviceId }, data: { lastBackupAt: backup.createdAt, backupIssue: null } })
      );
    }

    // Never return storageKey/checksum to the client — those are internal
    // bucket details, not something a restaurant or device needs to see.
    return {
      id: backup.id,
      createdAt: backup.createdAt,
      sizeBytes: backup.sizeBytes,
      status: backup.status,
      sourceKind: backup.sourceKind,
      verificationStatus: backup.verificationStatus,
      method: backup.method,
      cadence: backup.cadence
    };
  }

  async listForRestaurant(restaurantId: string) {
    return this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.backup.findMany({
        where: { restaurantId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          method: true,
          sourceKind: true,
          cadence: true,
          status: true,
          sizeBytes: true,
          createdAt: true,
          verificationStatus: true,
          verifiedAt: true,
          encrypted: true,
          retentionDays: true,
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
  async getDownloadUrl(
    restaurantId: string,
    backupId: string,
    fileRoute: string,
    actor: { actorType: 'PLATFORM' | 'TENANT'; actorId: string }
  ): Promise<string> {
    const backup = await this.prisma.runAsTenant(restaurantId, (tx) =>
      tx.backup.findFirst({ where: { id: backupId, restaurantId } })
    );
    if (!backup) throw new NotFoundException('Backup not found');
    if (backup.status !== 'COMPLETED') throw new NotFoundException('This backup attempt failed, so there is no file to download');
    await this.audit.log({
      actorType: actor.actorType,
      actorId: actor.actorId,
      restaurantId,
      action: 'BACKUP_DOWNLOAD_URL_ISSUED',
      category: 'OPS',
      details: { backupId }
    });
    return (await this.storage.getSignedDownloadUrl(backup.storageKey, backup.encrypted)) ?? fileRoute;
  }

  /** The original JSON of a backup, decrypted and decompressed on the server. See getDownloadUrl's doc comment (HIGH-03). */
  async getFile(
    restaurantId: string,
    backupId: string,
    actor: { actorType: 'PLATFORM' | 'TENANT'; actorId: string }
  ): Promise<{ body: string; filename: string }> {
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
      actorType: actor.actorType,
      actorId: actor.actorId,
      restaurantId,
      action: 'BACKUP_FILE_DOWNLOADED',
      category: 'OPS',
      details: { backupId }
    });
    return { body, filename: `jamanvaar-backup-${backup.createdAt.toISOString().slice(0, 10)}-${backup.id.slice(0, 8)}.json` };
  }

  /**
   * A full, readable PDF rendering of the same backup `getFile` returns — every record listed
   * (not just counts), for operators who want a human-readable archive copy. The JSON remains
   * the one Preview restore / Restore actually reads; this is read-only reporting alongside it.
   */
  async getPdf(
    restaurantId: string,
    backupId: string,
    actor: { actorType: 'PLATFORM' | 'TENANT'; actorId: string }
  ): Promise<{ buffer: Buffer; filename: string }> {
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
      actorType: actor.actorType,
      actorId: actor.actorId,
      restaurantId,
      action: 'BACKUP_PDF_DOWNLOADED',
      category: 'OPS',
      details: { backupId }
    });
    return { buffer, filename: `jamanvaar-backup-${backup.createdAt.toISOString().slice(0, 10)}-${backup.id.slice(0, 8)}.pdf` };
  }

  private readonly exports = new Map<string, ExportJob>();

  async startExport(owner: string, retry?: string, wait = false) {
    const previous = retry ? this.exportStatus(retry, owner) : null;
    const ids = previous?.lines.filter((x) => x.status !== 'Included').map((x) => x.id);
    if (previous && (previous.state !== 'Ready' || !ids?.length)) throw new BadRequestException('No failed rows to retry');
    if ([...this.exports.values()].some((x) => x.owner === owner && x.state === 'Building'))
      throw new ConflictException('An export is already running');
    const job: ExportJob = { id: randomUUID(), owner, path: '', state: 'Building', total: 0, lines: [], expiresAt: 0 };
    this.exports.set(job.id, job);
    const building = this.buildExport(job, ids)
      .then(() => {
        job.state = 'Ready';
      })
      .catch(() => {
        job.state = 'Failed';
        this.logger.error('Backup ZIP generation failed');
      })
      .finally(() => {
        const ttl = 15 * 60000;
        job.expiresAt = Date.now() + ttl;
        setTimeout(() => {
          this.exports.delete(job.id);
          if (job.path) void fs.unlink(job.path).catch(() => undefined);
        }, ttl).unref();
      });
    if (wait) await building;
    return { id: job.id };
  }

  exportStatus(id: string, owner: string) {
    const job = this.exports.get(id);
    if (!job || job.owner !== owner || (job.expiresAt && Date.now() >= job.expiresAt))
      throw new NotFoundException('Export expired or unavailable');
    return job;
  }

  private async buildExport(job: ExportJob, ids?: string[]) {
    const restaurants = await this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findMany({
        where: ids ? { id: { in: ids } } : {},
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          backups: {
            where: { status: 'COMPLETED', deviceId: null, OR: [{ sourceKind: 'CLOUD' }, { sourceKind: null }] },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            take: 1
          }
        }
      })
    );
    job.total = restaurants.length;
    job.path = join(tmpdir(), 'jamanvaar-' + job.id + '.zip');
    const archive = archiver('zip', { zlib: { level: 5 } });
    const done = pipeline(archive, createWriteStream(job.path, { flags: 'wx', mode: 0o600 }));
    void done.catch(() => undefined);
    try {
      for (const r of restaurants) {
        const backup = r.backups[0];
        const line: ExportLine = {
          id: r.id,
          name: r.name,
          backupId: backup?.id ?? '',
          status: 'Missing',
          reason: 'No completed snapshot',
          filename: ''
        };
        if (backup) {
          const checked = await this.inspectStoredBackup(backup);
          if (!checked.ok) Object.assign(line, { status: 'Unreadable', reason: checked.note });
          else if (!this.restorePlan(checked.parsed).restorableInCloud)
            Object.assign(line, { status: 'Unsupported', reason: 'No cloud tables in this snapshot' });
          else {
            try {
              const pdf = await buildBackupPdfBuffer(checked.parsed as Record<string, unknown>, {
                backupId: backup.id,
                restaurantName: r.name,
                createdAt: backup.createdAt,
                sizeBytes: backup.sizeBytes,
                method: backup.method
              });
              const name =
                (r.name
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '-')
                  .slice(0, 64) || 'restaurant') +
                '-' +
                backup.id +
                '.pdf';
              if (archive.destroyed) throw new Error('Stream closed');
              const written = once(archive, 'entry');
              archive.append(pdf, { name });
              await written;
              Object.assign(line, { status: 'Included', reason: '', filename: name });
            } catch (error) {
              if (archive.destroyed) throw error;
              Object.assign(line, { status: 'Failed', reason: 'Could not render PDF' });
            }
          }
        }
        job.lines.push(line);
      }
      if (archive.destroyed) throw new Error('Export stream closed');
      archive.append(
        csv([
          ['Restaurant ID', 'Restaurant', 'Snapshot ID', 'Result', 'Reason', 'File'],
          ...job.lines.map((l) => [l.id, l.name, l.backupId, l.status, l.reason, l.filename])
        ]),
        { name: 'manifest.csv' }
      );
      await archive.finalize();
      await done;
      await this.audit.log({
        actorType: 'PLATFORM',
        actorId: job.owner,
        action: 'BACKUP_BULK_PDF_EXPORTED',
        category: 'OPS',
        details: {
          restaurantsIncluded: job.lines.filter((l) => l.status === 'Included').length,
          restaurantsConsidered: job.total
        }
      });
    } catch (error) {
      archive.destroy();
      throw error;
    }
  }

  private async checkedSnapshot(id: string) {
    const backup = await this.prisma.runAsPlatform((tx) => tx.backup.findUnique({ where: { id } }));
    if (!backup || backup.status !== 'COMPLETED') throw new NotFoundException('Completed snapshot required');
    const checked = await this.inspectStoredBackup(backup);
    if (!checked.ok) throw new ConflictException(checked.note);
    return { ...checked, backup };
  }

  async viewSnapshot(id: string, restaurantId: string, actorId: string, section?: string, q?: string, offset?: string) {
    const { parsed, backup } = await this.checkedSnapshot(id);
    if (backup.restaurantId !== restaurantId) throw new NotFoundException('Snapshot not found');
    if (!this.restorePlan(parsed).restorableInCloud) throw new BadRequestException('Choose a cloud snapshot to browse records.');
    const view = snapshotView(parsed, String(section || ''), String(q || '').slice(0,120), Math.max(0, Math.trunc(Number(offset) || 0)));
    await this.audit.log({actorType:'PLATFORM',actorId,restaurantId,category:'BACKUP',action:'BACKUP_RECORDS_VIEWED',details:{id,section:view.key}});
    return view;
  }

  async report(id: string, format: string, actorId: string) {
    const { raw, parsed, backup } = await this.checkedSnapshot(id);
    if (format === 'encrypted') {
      if (!backup.encrypted || !this.storage.isEncrypted(raw)) throw new ConflictException('This snapshot is not encrypted');
    } else if (format !== 'csv' || !this.restorePlan(parsed).restorableInCloud)
      throw new BadRequestException('Cloud snapshot required for CSV');
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId,
      restaurantId: backup.restaurantId,
      action: 'BACKUP_REPORT_DOWNLOADED',
      category: 'BACKUP',
      details: { id, format }
    });
    return format === 'encrypted' ? raw : Buffer.from(reportRows(parsed));
  }

  async compare(first: string, second: string) {
    const a = await this.checkedSnapshot(first),
      b = await this.checkedSnapshot(second);
    if (
      a.backup.restaurantId !== b.backup.restaurantId ||
      first === second ||
      !this.restorePlan(a.parsed).restorableInCloud ||
      !this.restorePlan(b.parsed).restorableInCloud
    )
      throw new BadRequestException('Choose two cloud snapshots from one restaurant');
    return a.backup.createdAt <= b.backup.createdAt ? differences(a.parsed, b.parsed) : differences(b.parsed, a.parsed);
  }

  async health(restaurantId?: string) {
    const { offsite } = this.storage.describe();
    const policies = await this.policies();
    const day = 86400000,
      now = Date.now();
    const [fleet, tests, deletions, counts] = await this.prisma.runAsPlatform(async (tx) =>
      Promise.all([
        tx.restaurant.findMany({
          where: restaurantId ? {id: restaurantId} : {},
          orderBy: { name: 'asc' },
          select: {
            id: true,
            name: true,
            status: true,
            deletedAt: true,
            timezone: true,
            devices: {
              where: { status: 'ACTIVE', type: { in: ['POS', 'POS_ADMIN'] } },
              select: {
                id: true,
                name: true,
                type: true,
                branchId: true,
                lastSeenAt: true,
                lastSyncAt: true,
                lastBackupAt: true,
                lastLocalRecoveryAt:true,
                lastClosingRecoveryAt:true,
                localRecoveryIssue:true,
                backupRequestedAt: true,
                backupPending: true,
                backupPendingSince: true,
                backupIssue: true,
                backupCheckedAt: true,
                backups: {
                  take: 1,
                  orderBy: { createdAt: 'desc' },
                  select: { verificationStatus: true, status: true, sourceKind: true }
                }
              }
            },
            branches: { select: { name: true, id: true } },
            backups: {
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                status: true,
                createdAt: true,
                verificationStatus: true,
                verifiedAt: true,
                sizeBytes: true,
                retentionDays: true,
                deviceId: true,
                sourceKind: true,
                cadence: true
              }
            }
          }
        }),
        tx.auditLog.findMany({
          where: { restaurantId,
            action: { in: ['BACKUP_RESTORE_TEST_FAILED', 'BACKUP_RESTORE_TEST_PASSED'] },
            createdAt: { gte: new Date(now - 90 * day) }
          },
          orderBy: { createdAt: 'desc' },
          select: { restaurantId: true, action: true, createdAt: true, details: true }
        }),
        tx.auditLog.findMany({
          where: { restaurantId, action: 'RESTAURANT_DELETED' },
          distinct: ['restaurantId'],
          orderBy: { createdAt: 'desc' },
          select: { restaurantId: true, actorId: true, details: true }
        }),
        tx.$queryRaw<{ restaurantId: string; backupId: string; counts: Record<string, number> }[]>(Prisma.sql`
        SELECT "restaurantId","backupId",counts FROM (
          SELECT "restaurantId", details->>'backupId' AS "backupId", details->'cloudCounts' AS counts,
            row_number() OVER(PARTITION BY "restaurantId" ORDER BY "createdAt" DESC) AS rank
          FROM "AuditLog" WHERE action='BACKUP_CREATED' AND details->>'cloudCounts' IS NOT NULL
          ${restaurantId ? Prisma.sql`AND "restaurantId" = ${restaurantId}` : Prisma.empty}
          AND "createdAt">NOW()-INTERVAL '90 days'
        ) recent WHERE rank<=2 ORDER BY rank`)
      ])
    );
    return fleet.map(({ backups, ...r }) => {
      const completed = backups.filter((b) => b.status === 'COMPLETED');
      const policy = policies.get(r.id);
      const periods = windows(r.timezone, policy, now);
      const cloud = completed.filter((b) => !b.deviceId && (b.sourceKind === 'CLOUD' || (!b.sourceKind && b.cadence)));
      const last = cloud.find((b) => b.cadence === 'DAILY');
      const week = cloud.find((b) => b.cadence === 'WEEKLY');
      const active =
        !r.deletedAt && r.status === 'ACTIVE' && this.backupScheduleEnabled() && this.config.get('JOBS_DISABLED') !== 'true';
      const dailyOk = !!last && last.createdAt >= periods.DAILY.start;
      const weeklyOk = !!week && week.createdAt >= periods.WEEKLY.start;
      const history = tests.filter((t) => t.restaurantId === r.id);
      const test = history.find((t) => (t.details as any)?.backupId === last?.id);
      const passed = history.find((t) => t.action.endsWith('PASSED'));
      const deleted = r.deletedAt ? deletions.find((d) => d.restaurantId === r.id) : undefined;
      const final = completed.find((b) => b.id === (deleted?.details as any)?.finalBackupId);
      const bytes = (days: number) =>
        completed.filter((b) => b.createdAt.getTime() > now - days * day).reduce((n, b) => n + b.sizeBytes, 0);
      const alerts: string[] = [];
      if (
        active &&
        r.devices.some(
          (d) => d.backupIssue || d.backups[0]?.status === 'FAILED' || d.backups[0]?.verificationStatus === 'CORRUPT'
        )
      )
        alerts.push('Device backup failed');
      if(active && r.devices.some(d=>d.localRecoveryIssue))alerts.push('Local recovery unavailable');
      if(active && r.devices.some(d=>d.lastLocalRecoveryAt && now-d.lastLocalRecoveryAt.getTime()>2*3600000 && d.backupCheckedAt && now-d.backupCheckedAt.getTime()<1800000))
        alerts.push('Local recovery overdue');
      if (
        active &&
        r.devices.some((d) => d.backupPending && d.backupPendingSince && now - d.backupPendingSince.getTime() > 1800000)
      )
        alerts.push('Sync pending over 30 minutes');
      if (active && r.devices.some((d) => d.backupRequestedAt && now - d.backupRequestedAt.getTime() > 1800000))
        alerts.push('Device request overdue');
      const [current, previous] = counts.filter((c) => c.restaurantId === r.id);
      if (current && previous) {
        for (const field of ['syncedEntities', 'syncedOrders', 'users','CUSTOMER','MENU_ITEM','INVENTORY_ITEM','CUSTOMER_CREDIT_PAYMENT']) {
          if (previous.counts[field] > 0 && (current.counts[field] === 0 || (previous.counts[field] >= 10 && current.counts[field] < previous.counts[field] * 0.7)))
            alerts.push(field.replace(/_/g,' ').toLowerCase() + ' fell from ' + previous.counts[field] + ' to ' + current.counts[field]);
        }
      }
      if (backups[0]?.status === 'FAILED') alerts.push('Snapshot failed');
      if (last?.verificationStatus === 'CORRUPT') alerts.push('Verification failed');
      if (test?.action.endsWith('FAILED')) alerts.push('Restore test failed');
      if (active && !dailyOk) alerts.push('Overdue');
      if (active && !weeklyOk) alerts.push('Weekly overdue');
      if (active && policy.monthly && !cloud.some((row) => row.cadence === 'MONTHLY' && row.createdAt >= periods.MONTHLY.start))
        alerts.push('Monthly overdue');
      if (week?.verificationStatus === 'CORRUPT') alerts.push('Weekly verification failed');
      const total = completed.reduce((n, b) => n + b.sizeBytes, 0);
      const limit = Number(this.config.get('BACKUP_RESTAURANT_LIMIT_BYTES'));
      if (limit > 0 && total >= limit * 0.9) alerts.push('Storage above 90%');
      return {
        ...r,
        alerts,
        bytes: total,
        month: bytes(30),
        previousMonth: bytes(60) - bytes(30),
        policy,
        defaultPolicy: policies.get('default'),
        custom: policies.custom(r.id),
        offsite,
        weekly: week?.createdAt,
        weeklyVerified: week?.verificationStatus === 'VERIFIED',
        weeklyNext: active ? periods.WEEKLY.next : null,
        last: last?.createdAt,
        verified: cloud
          .filter((b) => b.verificationStatus === 'VERIFIED')
          .map((b) => b.verifiedAt)
          .sort((a, b) => Number(b) - Number(a))[0],
        passed: passed?.createdAt,
        tested: test?.action.endsWith('PASSED') ?? false,
        protected:
          active &&
          !alerts.some((x) => x.toLowerCase().includes('overdue')) &&
          dailyOk &&
          weeklyOk &&
          week?.verificationStatus === 'VERIFIED' &&
          last?.verificationStatus === 'VERIFIED' &&
          !alerts.some((x) => x.includes('failed')),
        next: active ? periods.DAILY.next : null,
        deletedBy: deleted?.actorId,
        finalId: final?.id,
        finalVerified: final?.verificationStatus === 'VERIFIED',
        expires: final ? new Date(final.createdAt.getTime() + final.retentionDays * day) : null
      };
    });
  }

  async testDue() {
    if (!this.backupScheduleEnabled()) return { checked: 0 };
    const due = await this.prisma.runAsPlatform((tx) =>
      tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT latest.id FROM "Restaurant" r CROSS JOIN LATERAL (
        SELECT b.id,b."verificationStatus",b.cadence FROM "Backup" b
        WHERE b."restaurantId"=r.id AND b.status='COMPLETED' AND b.cadence='DAILY'
        ORDER BY b."createdAt" DESC LIMIT 1
      ) latest WHERE r."deletedAt" IS NULL AND r.status='ACTIVE' AND latest."verificationStatus"='VERIFIED'
      AND NOT EXISTS (SELECT 1 FROM "AuditLog" a WHERE a."restaurantId"=r.id
        AND a.action IN ('BACKUP_RESTORE_TEST_PASSED','BACKUP_RESTORE_TEST_FAILED')
        AND a.details->>'backupId'=latest.id)
      ORDER BY r.id LIMIT 3`)
    );
    let failed = 0;
    for (const row of due) if (!(await this.testRestore(row.id, null)).ok) failed++;
    return { checked: due.length, failed };
  }

  async listAllForPlatform(
    query: {
      restaurantId?: string;
      branch?: string;
      cadence?: string;
      deviceId?: string;
      method?: string;
      from?: string;
      until?: string;
      q?: string;
      status?: string;
      page?: unknown;
      pageSize?: unknown;
    } = {}
  ) {
    const paging = parsePaging(query);
    const q = query.q?.trim();
    if ([query.from, query.until].some((date) => date && !Number.isFinite(Date.parse(date))))
      throw new BadRequestException('Invalid date');
    const where: Prisma.BackupWhereInput = {
      restaurantId: query.restaurantId || undefined,
      deviceId: query.deviceId || undefined,
      cadence:
        query.cadence && Object.prototype.hasOwnProperty.call(retention, query.cadence)
          ? (query.cadence as BackupCadence)
          : undefined,
      method: query.method === 'MANUAL' || query.method === 'AUTOMATIC' ? query.method : undefined,
      ...(query.branch
        ? {
            OR: [
              { device: { branchId: query.branch } },
              { deviceId: null, restaurant: { branches: { some: { id: query.branch } } } }
            ]
          }
        : {}),
      createdAt: { gte: query.from ? new Date(query.from) : undefined, lt: query.until ? new Date(query.until) : undefined },
      ...(query.status === 'COMPLETED' || query.status === 'FAILED' ? { status: query.status } : {}),
      // Matches the restaurant name or the snapshot id — the frontend's own search box used to
      // match both, client-side, over whatever page was already loaded.
      ...(q
        ? {
            AND: {
              OR: [{ restaurant: { name: { contains: q, mode: 'insensitive' } } }, { id: { contains: q, mode: 'insensitive' } }]
            }
          }
        : {})
    };
    const window: { skip?: number; take: number } = paging.paged ? { skip: paging.skip, take: paging.take } : { take: 100 };
    // Backup is under forced row-level security: outside a context wrapper a non-superuser role sees no rows.
    const [backups, matching, totalCount, completedCount, failedCount, totalBytesAggregate, lastOk] =
      await this.prisma.runAsPlatform(
        async (tx) =>
          [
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
            await tx.backup.findFirst({
              where: { status: 'COMPLETED' },
              orderBy: { createdAt: 'desc' },
              select: { createdAt: true }
            })
          ] as const
      );

    const rows = backups.map((b) => ({
      id: b.id,
      restaurantId: b.restaurantId,
      restaurantName: b.restaurant.name,
      restaurantCity: b.restaurant.city,
      sourceKind: b.sourceKind,
      deviceId: b.deviceId,
      deviceType: b.device?.type ?? (b.sourceKind?.startsWith('DEVICE') ? 'Past terminal' : 'PLATFORM'),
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

  async triggerForRestaurant(restaurantId: string, retentionDays = 30) {
    const snapshotPayload = await this.buildRestaurantSnapshot(restaurantId, 'SUPER_ADMIN_OPERATOR');
    return this.createBackup(restaurantId, snapshotPayload, { method: 'MANUAL', retentionDays });
  }

  /**
   * Deletes backups past their own retention (30 days by default): the object first, then the row.
   * Run by the scheduler; safe to repeat. A failed object delete keeps the row so it is retried.
   */
  async applyRetention() {
    const expired = await this.prisma.runAsPlatform((tx) =>
      tx.$queryRaw<Array<{ id: string; storageKey: string }>>(Prisma.sql`
        SELECT id, "storageKey" FROM "Backup" b
        WHERE NOT (b.status='COMPLETED' AND b."deviceId" IS NULL AND b."verificationStatus"='VERIFIED'
          AND b.cadence IN ('DAILY','WEEKLY','MONTHLY') AND NOT EXISTS (SELECT 1 FROM "Backup" newer
          WHERE newer."restaurantId"=b."restaurantId" AND newer.cadence=b.cadence AND newer."deviceId" IS NULL
          AND newer.status='COMPLETED' AND newer."verificationStatus"='VERIFIED' AND newer."createdAt">b."createdAt")
          AND EXISTS (SELECT 1 FROM "Restaurant" r WHERE r.id=b."restaurantId" AND r."deletedAt" IS NULL))
        AND NOT (b.status='COMPLETED' AND b."deviceId" IS NOT NULL AND NOT EXISTS
          (SELECT 1 FROM "Backup" newer WHERE newer."deviceId"=b."deviceId" AND newer.status='COMPLETED' AND newer."verificationStatus"='VERIFIED' AND newer."createdAt">b."createdAt"))
        AND "createdAt" < ${ts(new Date())} - ("retentionDays" * INTERVAL '1 day')
        LIMIT 500`)
    );
    const deletedIds: string[] = [];
    for (const b of expired) {
      try {
        if (b.storageKey) await this.storage.delete(b.storageKey);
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

  private async policies(restaurantId?: string) {
    const rows = await this.prisma.runAsPlatform((tx) =>
      tx.platformSetting.findMany({
        where: {
          key: restaurantId ? { in: [policyPrefix + 'default', policyPrefix + restaurantId] } : { startsWith: policyPrefix }
        },
        select: { key: true, value: true }
      })
    );
    const settings = new Map<string, Policy>();
    for (const row of rows) {
      const parsed = policySchema.safeParse(row.value);
      if (parsed.success) settings.set(row.key.slice(policyPrefix.length), parsed.data);
    }
    return {
      get: (id: string) => settings.get(id) ?? settings.get('default') ?? defaults,
      custom: (id: string) => settings.has(id)
    };
  }

  async saveSchedule(id: string, value: unknown, actor: PlatformUser) {
    const key = policyPrefix + id;
    const parsed = policySchema.safeParse(value);
    if (!parsed.success && !(value === null && id !== 'default')) throw new BadRequestException('Invalid backup schedule');
    await this.prisma.runAsPlatform(async (tx) => {
      if (id !== 'default' && !(await tx.restaurant.findFirst({ where: { id, deletedAt: null } })))
        throw new NotFoundException('Active account required');
      if (parsed.success)
        await tx.platformSetting.upsert({
          where: { key },
          create: { key, category: 'BACKUP', value: parsed.data, updatedBy: actor.id },
          update: { value: parsed.data, updatedBy: actor.id }
        });
      else await tx.platformSetting.deleteMany({ where: { key } });
      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          action: 'BACKUP_SCHEDULE_CHANGED',
          category: 'BACKUP',
          details: { id, value }
        },
        tx
      );
    });
    return { ok: true };
  }

  private async sweep(cadence: BackupCadence) {
    if (!this.backupScheduleEnabled()) return { created: 0, failed: 0, skipped: 'scheduled backups are off' };
    const policies = await this.policies();
    const fleet = await this.prisma.runAsPlatform((tx) =>
      tx.restaurant.findMany({
        where: { status: 'ACTIVE', deletedAt: null },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          timezone: true,
          backups: {
            where: { cadence, status: 'COMPLETED', deviceId: null },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { createdAt: true, verificationStatus: true, id: true }
          }
        }
      })
    );
    let created = 0,
      failed = 0;
    const now = Date.now();
    for (const r of fleet) {
      const period = windows(r.timezone, policies.get(r.id), now)[cadence];
      const last = r.backups[0];
      if (!period.enabled || (last && last.createdAt >= period.start && last.verificationStatus !== 'CORRUPT')) continue;
      if (created >= 50 || failed >= 50) break;
      const periodKey = [r.id, cadence, period.start.toISOString(), last?.verificationStatus === 'CORRUPT' ? last.id : ''].join(
        '/'
      );
      try {
        await this.createBackup(r.id, await this.buildRestaurantSnapshot(r.id, 'SCHEDULE'), {
          method: 'AUTOMATIC',
          cadence,
          periodKey,
          retentionDays: retention[cadence]
        });
        created++;
      } catch {
        failed++;
      }
    }
    return { created, failed };
  }

  snapshotStaleRestaurants() {
    return this.sweep('DAILY');
  }
  snapshotWeeklyRestaurants() {
    return this.sweep('WEEKLY');
  }
  snapshotMonthlyRestaurants() {
    return this.sweep('MONTHLY');
  }
  snapshotHourlyRestaurants() {
    return this.sweep('HOURLY');
  }

  async deviceStatus(device: Device, pending: number, issue?: string | null, local?:{saved?:number;closing?:number;issue:boolean}) {
    const policy = (await this.policies(device.restaurantId)).get(device.restaurantId);
    const rid = device.restaurantId;
    return this.prisma.runAsTenant(rid, async (tx) => {
      const checkedAt = new Date();
      if (pending > 0) {
        // Keep the original start time across check-ins until the queue drains.
        await tx.device.updateMany({
          where: { id: device.id, restaurantId: rid, backupPendingSince: null },
          data: { backupPendingSince: checkedAt }
        });
      }
      const info = await tx.device.update({
        where: { id: device.id, restaurantId: rid },
        data: {
          ...(local?{
            lastLocalRecoveryAt:local.saved?new Date(local.saved):null,
            lastClosingRecoveryAt:local.closing?new Date(local.closing):null,
            localRecoveryIssue:local.issue
          }:{}),
          backupCheckedAt: checkedAt,
          backupPending: pending,
          backupPendingSince: pending ? undefined : null,
          backupIssue: issue
        },
        select: { backupRequestedAt: true, restaurant: { select: { timezone: true, status: true, deletedAt: true } } }
      });
      const schedule = windows(info.restaurant.timezone, policy);
      const latest = (cadence?: BackupCadence) =>
        tx.backup.findFirst({
          where: { restaurantId: rid, deviceId: cadence ? null : device.id, cadence, status: 'COMPLETED' },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true, verificationStatus: true, sourceKind: true }
        });
      const enabled =
        this.backupScheduleEnabled() &&
        this.config.get('JOBS_DISABLED') !== 'true' &&
        !info.restaurant.deletedAt &&
        info.restaurant.status === 'ACTIVE';
      const storage = this.storage.describe();
      return {
        deviceId: device.id,
        offsite: storage.offsite,
        encryptionEnabled: storage.encryptionEnabled,
        requested: info.backupRequestedAt,
        device: await latest(),
        daily: await latest('DAILY'),
        weekly: await latest('WEEKLY'),
        monthly: await latest('MONTHLY'),
        next: enabled ? schedule.DAILY.next : null,
        weeklyNext: enabled ? schedule.WEEKLY.next : null,
        monthlyNext: enabled && policy.monthly ? schedule.MONTHLY.next : null,
        monthlySince: schedule.MONTHLY.start,
        dailySince: schedule.DAILY.start,
        weeklySince: schedule.WEEKLY.start,
        timezone: info.restaurant.timezone
      };
    });
  }

  async requestBackup(id: string, actor: PlatformUser) {
    const device = await this.prisma.runAsPlatform((tx) =>
      tx.device.findFirst({
        where: { id, status: 'ACTIVE', type: { in: ['POS', 'POS_ADMIN'] }, restaurant: { deletedAt: null } },
        select: { restaurantId: true }
      })
    );
    if (!device) throw new NotFoundException('Active POS device required');
    return this.prisma.runAsPlatform(async (tx) => {
      const result = await tx.device.update({
        where: { id },
        data: { backupRequestedAt: new Date() },
        select: { backupRequestedAt: true }
      });
      await this.audit.log(
        {
          actorType: 'PLATFORM',
          actorId: actor.id,
          restaurantId: device.restaurantId,
          action: 'DEVICE_BACKUP_REQUESTED',
          category: 'BACKUP',
          details: { id }
        },
        tx
      );
      return result;
    });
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
        details: {
          backupId: backup.id,
          checksum: backup.checksumSha256,
          sizeBytes: backup.sizeBytes,
          note: inspected.ok ? 'Checksum matches and the file parses.' : inspected.note,
          automated: true
        }
      });
      if (inspected.ok) verified++;
      else corrupt++;
    }
    return { checked: due.length, verified, corrupt };
  }

  async previewRestore(
    backupId: string,
    targetType: 'STAGING_PREVIEW' | 'PRODUCTION_RESTORE',
    actor: PlatformUser,
    scope: unknown = 'FULL'
  ) {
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
    const selected = selectScope(inspected.parsed, scope);
    const previewSummary = {
      scope,
      restaurantId: backup.restaurantId,
      restaurantName: backup.restaurant.name,
      backupCreatedAt: backup.createdAt,
      backupSizeBytes: backup.sizeBytes,
      targetEnvironment:
        'Live restaurant (cloud database) — there is no isolated preview environment; confirming this restores real, live data',
      counts: this.summarizePayload(selected),
      ...this.restorePlan(selected)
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
    data: {
      syncedEntities?: Array<Record<string, unknown>>;
      syncedOrders?: Array<Record<string, unknown>>;
      orderPaymentEntries?: Array<Record<string, unknown>>;
    },
    trustedFinancialEvidence: boolean
  ) {
    for (const id of [...new Set((data.syncedOrders ?? []).map((o) => String(o.externalOrderId)))].sort())
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'order:' + restaurantId + ':' + id}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'entity:' + restaurantId}))`;
    let syncedEntities = 0;
    let syncedOrders = 0;
    let protectedOrders = 0;
    let paymentEntries = 0;
    let protectedEntities = 0;
    for (const e of data.syncedEntities ?? []) {
      if (COMPLETE_RECOVERY_ENTITY_TYPES.has(String(e.entityType))) {
        protectedEntities++;
        continue;
      }
      await tx.syncedEntity.upsert({
        where: {
          restaurantId_entityType_externalId: { restaurantId, entityType: String(e.entityType), externalId: String(e.externalId) }
        },
        create: {
          restaurantId,
          entityType: String(e.entityType),
          externalId: String(e.externalId),
          payload: e.payload as Prisma.InputJsonValue,
          syncVersion: 1
        },
        update: { payload: e.payload as Prisma.InputJsonValue, syncVersion: { increment: 1 } }
      });
      syncedEntities++;
    }
    for (const o of data.syncedOrders ?? []) {
      const externalOrderId = String(o.externalOrderId);
      const existing = await tx.syncedOrder.findUnique({
        where: { restaurantId_externalOrderId: { restaurantId, externalOrderId } }
      });
      // An old snapshot must never reverse a newer collection/refund or delete its audit trail.
      if (
        existing &&
        (COLLECTED_ORDER_STATUSES.has(existing.paymentStatus ?? '') ||
          (await tx.orderPaymentEntry.count({ where: { restaurantId, orderId: existing.id } })))
      ) {
        protectedOrders++;
        continue;
      }
      const entries = (data.orderPaymentEntries ?? []).filter((entry) => entry.orderId === o.id);
      if (entries.length && !trustedFinancialEvidence) {
        throw new ConflictException(
          'Confirmed collection evidence can only be restored from an authenticated server snapshot for this restaurant'
        );
      }
      if (
        entries.some(
          (entry) =>
            entry.restaurantId !== restaurantId ||
            !['COLLECTION', 'REFUND'].includes(String(entry.kind)) ||
            !Number.isSafeInteger(entry.amount) ||
            Number(entry.amount) <= 0
        )
      ) {
        throw new ConflictException('Backup has invalid or cross-restaurant collection evidence');
      }
      const balance = paymentBalance(
        Number(o.totalAmount),
        entries.map((entry) => ({ kind: String(entry.kind), amount: Number(entry.amount) }))
      );
      if (COLLECTED_ORDER_STATUSES.has(String(o.paymentStatus)) && balance.outstandingPaise !== 0) {
        throw new ConflictException(
          'This snapshot lacks confirmed collection evidence for a settled order. Use a complete database recovery; do not reconstruct financial history from a payment status alone'
        );
      }
      if (
        (o.paymentStatus === 'PARTIALLY_REFUNDED' &&
          (balance.refundedPaise <= 0 || balance.refundedPaise >= balance.totalPaise)) ||
        (o.paymentStatus === 'REFUNDED' && balance.refundedPaise !== balance.totalPaise)
      ) {
        throw new ConflictException('Backup refund state does not match its confirmed refund evidence');
      }
      const originalMeta =
        o.meta && typeof o.meta === 'object' && !Array.isArray(o.meta) ? (o.meta as Record<string, unknown>) : {};
      if (
        entries.length &&
        typeof originalMeta.refundAmountPaise === 'number' &&
        originalMeta.refundAmountPaise !== balance.refundedPaise
      ) {
        throw new ConflictException('Backup refund amount does not match its confirmed refund evidence');
      }
      if (o.branchId && !(await tx.branch.findFirst({ where: { id: String(o.branchId), restaurantId } }))) {
        throw new ConflictException('Restore the original branch before restoring its orders');
      }
      const device = o.deviceId
        ? await tx.device.findFirst({ where: { id: String(o.deviceId), restaurantId }, select: { id: true } })
        : null;
      const fields = {
        seq: await nextSyncSequence(tx, restaurantId),
        orderType: String(o.orderType),
        status: String(o.status),
        tableId: (o.tableId as string) ?? null,
        tableLabel: (o.tableLabel as string) ?? null,
        items: o.items as Prisma.InputJsonValue,
        subtotal: Number(o.subtotal),
        taxAmount: Number(o.taxAmount),
        discountAmount: Number(o.discountAmount ?? 0),
        totalAmount: Number(o.totalAmount),
        notes: (o.notes as string) ?? null,
        paymentStatus: (o.paymentStatus as string) ?? null,
        paymentMethod: (o.paymentMethod as string) ?? null,
        meta: entries.length
          ? ({
              ...originalMeta,
              refundAmountPaise: balance.refundedPaise,
              paymentAllocationSummary: { collectedPaise: balance.collectedPaise, outstandingPaise: balance.outstandingPaise }
            } as Prisma.InputJsonValue)
          : ((o.meta as Prisma.InputJsonValue) ?? undefined),
        branchId: (o.branchId as string) ?? null,
        source: typeof o.source === 'string' ? o.source : 'POS',
        publicOrderId: typeof o.publicOrderId === 'string' ? o.publicOrderId : null,
        qrCodeId: typeof o.qrCodeId === 'string' ? o.qrCodeId : null,
        menuVersion: typeof o.menuVersion === 'number' ? o.menuVersion : null,
        deviceId: device?.id ?? null,
        ...(typeof o.createdAt === 'string' ? { createdAt: new Date(o.createdAt) } : {})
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
          if (
            prior.restaurantId !== restaurantId ||
            prior.orderId !== saved.id ||
            prior.kind !== entry.kind ||
            prior.amount !== entry.amount
          )
            throw new ConflictException('Backup payment reference conflicts with live financial history');
          continue;
        }
        await tx.orderPaymentEntry.create({
          data: {
            ...(typeof entry.id === 'string' ? { id: entry.id } : {}),
            restaurantId,
            branchId: saved.branchId,
            orderId: saved.id,
            kind: String(entry.kind),
            amount: Number(entry.amount),
            currency: typeof entry.currency === 'string' ? entry.currency : 'INR',
            method: String(entry.method),
            reference,
            actorId: typeof entry.actorId === 'string' ? entry.actorId : null,
            evidence: (entry.evidence as Prisma.InputJsonValue) ?? undefined,
            ...(typeof entry.createdAt === 'string' ? { createdAt: new Date(entry.createdAt) } : {})
          }
        });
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
  async testRestore(backupId: string, actor: PlatformUser | null) {
    const backup = await this.prisma.runAsPlatform((tx) =>
      tx.backup.findUnique({ where: { id: backupId }, include: { restaurant: true } })
    );
    if (!backup) throw new NotFoundException('Backup not found');

    const inspected = await this.inspectStoredBackup(backup);
    if (!inspected.ok) {
      await this.audit.log({
        actorType: actor ? 'PLATFORM' : 'SYSTEM',
        actorId: actor?.id,
        restaurantId: backup.restaurantId,
        action: 'BACKUP_RESTORE_TEST_FAILED',
        category: 'BACKUP',
        details: { backupId, stage: 'integrity', message: inspected.note }
      });
      return { ok: false, stage: 'integrity' as const, message: inspected.note };
    }
    const plan = this.restorePlan(inspected.parsed);
    if (!plan.restorableInCloud) {
      await this.audit.log({
        actorType: actor ? 'PLATFORM' : 'SYSTEM',
        actorId: actor?.id,
        restaurantId: backup.restaurantId,
        action: 'BACKUP_RESTORE_TEST_FAILED',
        category: 'BACKUP',
        details: { backupId, stage: 'plan' }
      });
      return {
        ok: false,
        stage: 'plan' as const,
        message: plan.notRestored[0] ?? 'This backup cannot be restored into the cloud database.'
      };
    }

    const data = inspected.parsed as {
      syncedEntities?: Array<Record<string, unknown>>;
      syncedOrders?: Array<Record<string, unknown>>;
      orderPaymentEntries?: Array<Record<string, unknown>>;
    };
    const trustedFinancialEvidence = this.trustedFinancialSnapshot(inspected.parsed, backup.restaurantId);

    const ROLLBACK = Symbol('dry-run-rollback');
    let outcome:
      | {
          syncedEntities: number;
          syncedOrders: number;
          protectedOrders: number;
          paymentEntries: number;
          protectedEntities: number;
        }
      | undefined;
    try {
      await this.prisma.runAsTenant(backup.restaurantId, async (tx) => {
        outcome = await this.applyRestoreWrites(tx, backup.restaurantId, data, trustedFinancialEvidence);
        // Every write above is real and already executed against this transaction -- throwing
        // here is what makes Prisma roll all of it back instead of committing it.
        throw ROLLBACK;
      });
    } catch (err) {
      if (err !== ROLLBACK) {
        await this.audit.log({
          actorType: actor ? 'PLATFORM' : 'SYSTEM',
          actorId: actor?.id,
          restaurantId: backup.restaurantId,
          action: 'BACKUP_RESTORE_TEST_FAILED',
          category: 'BACKUP',
          details: { backupId, stage: 'apply', message: err instanceof Error ? err.message : String(err) }
        });
        return { ok: false, stage: 'apply' as const, message: err instanceof Error ? err.message : 'The restore would fail.' };
      }
    }

    await this.audit.log({
      actorType: actor ? 'PLATFORM' : 'SYSTEM',
      actorId: actor?.id,
      restaurantId: backup.restaurantId,
      action: 'BACKUP_RESTORE_TEST_PASSED',
      category: 'BACKUP',
      details: { backupId, wouldRestore: outcome }
    });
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
    const selected = selectScope(inspected.parsed, (job.previewSummary as any)?.scope ?? 'FULL');
    const plan = this.restorePlan(selected);
    if (!plan.restorableInCloud) {
      await this.audit.log({
        actorType: 'PLATFORM',
        actorId: actor.id,
        restaurantId: job.restaurantId,
        action: 'BACKUP_RESTORE_REFUSED',
        category: 'BACKUP',
        details: { jobId, backupId: job.backupId, reason: 'backup came from a terminal' }
      });
      throw new NotImplementedException(plan.notRestored[0]);
    }

    // Claim the job first, so two confirmations cannot both restore.
    const claimed = await this.prisma.runAsPlatform((tx) =>
      tx.backupRestoreJob.updateMany({
        where: { id: jobId, status: 'PREVIEW_READY' },
        data: { status: 'RESTORING', confirmedAt: new Date() }
      })
    );
    if (claimed.count === 0) throw new ConflictException('This restore job is already being handled.');

    try {
      // A REAL safety snapshot of what is there now, so the restore can itself be undone.
      const safety = await this.triggerForRestaurant(job.restaurantId);
      const verifiedSafety = await this.verifyBackup(safety.id, actor);
      if (verifiedSafety.verificationStatus !== 'VERIFIED')
        throw new ConflictException('Safety copy failed verification. Restore cancelled.');
      const data = selected as {
        syncedEntities?: Array<Record<string, unknown>>;
        syncedOrders?: Array<Record<string, unknown>>;
        orderPaymentEntries?: Array<Record<string, unknown>>;
      };
      const trustedFinancialEvidence = this.trustedFinancialSnapshot(inspected.parsed, job.restaurantId);

      const restored = await this.prisma.runAsTenant(job.restaurantId, (tx) =>
        this.applyRestoreWrites(tx, job.restaurantId, data, trustedFinancialEvidence)
      );

      const updated = await this.prisma.runAsPlatform((tx) =>
        tx.backupRestoreJob.update({
          where: { id: jobId },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            previewSummary: {
              ...((job.previewSummary as object) ?? {}),
              restored,
              safetyBackupId: safety.id
            } as Prisma.InputJsonValue
          }
        })
      );
      await this.audit.log({
        actorType: 'PLATFORM',
        actorId: actor.id,
        restaurantId: job.restaurantId,
        action: 'BACKUP_RESTORE_EXECUTED',
        category: 'BACKUP',
        details: { jobId, backupId: job.backupId, restored, safetyBackupId: safety.id }
      });
      for (const kind of ['orders', 'entities', 'menu'] as const)
        this.realtime.publish({ restaurantId: job.restaurantId, branchId: null, kind });
      return { ...updated, restored, safetyBackupId: safety.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.runAsPlatform((tx) =>
        tx.backupRestoreJob.update({
          where: { id: jobId },
          data: { status: 'FAILED', errorMessage: message.slice(0, 500), completedAt: new Date() }
        })
      );
      throw err;
    }
  }

  async createFromTenant(user: User, payload: unknown, checkpoint = false) {
    return this.createBackup(user.restaurantId, payload, {
      method: 'MANUAL',
      actorUserId: user.id,
      sourceKind: checkpoint ? 'BEFORE_CHANGE' : 'TENANT'
    });
  }

  async createFromDevice(device: Device, payload: unknown, requested?: string) {
    const complete = (payload as any)?.format === 'jamanvaar-local-recovery';
    const backup = await this.createBackup(device.restaurantId, payload, {
      method: 'AUTOMATIC',
      deviceId: device.id,
      sourceKind: complete ? 'DEVICE_SQLITE' : 'DEVICE_DATA',
      retentionDays: 2
    });
    if (requested && Number.isFinite(Date.parse(requested)))
      await this.prisma.runAsTenant(device.restaurantId, (tx) =>
        tx.device.updateMany({
          where: { id: device.id, backupRequestedAt: new Date(requested) },
          data: { backupRequestedAt: null }
        })
      );
    return backup;
  }
}
