import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { statfs } from 'node:fs/promises';
import { PrismaService } from '../../prisma/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { IncidentsService } from '../incidents/incidents.service';
import { SyncObservabilityService } from '../sync-observability/sync-observability.service';

const START_TIME = Date.now();
const CHECK_INTERVAL_MS = 15 * 60 * 1000;

export type CheckStatus = 'OK' | 'WARNING' | 'CRITICAL';

export interface HealthCheckResult {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

/**
 * Super Admin feature request: "health checks/alerts for payments/sync/jobs/disk, auto-open
 * incidents". The existing /system-health endpoint only ever reported API/DB liveness; nothing
 * looked at whether scheduled jobs were actually succeeding, whether sync was healthy, whether
 * payments were failing at an unusual rate, or whether the server was running low on disk --
 * and nothing ever turned a problem into an incident on its own. This runs those checks (on
 * its own timer, independent of JobsService's own job list, so the two schedulers can't ever
 * form a circular dependency on each other) and opens/updates/resolves a SYSTEM incident per
 * check via IncidentsService.openOrUpdate/autoResolve -- one incident per ongoing problem, not
 * a new one every run.
 */
@Injectable()
export class SystemHealthService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SystemHealthService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly incidents: IncidentsService,
    private readonly sync: SyncObservabilityService
  ) {}

  private get schedulerEnabled(): boolean {
    return this.config.get<string>('NODE_ENV') !== 'test' && this.config.get<string>('JOBS_DISABLED') !== 'true';
  }

  onApplicationBootstrap() {
    if (!this.schedulerEnabled) return;
    this.timer = setInterval(() => void this.runChecksAndOpenIncidents().catch((err) => this.logger.error(`Health check run failed: ${err}`)), CHECK_INTERVAL_MS);
    this.timer.unref();
    setTimeout(() => void this.runChecksAndOpenIncidents().catch((err) => this.logger.error(`Health check run failed: ${err}`)), 45_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async checkDatabase(): Promise<HealthCheckResult & { latencyMs: number | null }> {
    try {
      const start = Date.now();
      await this.prisma.$queryRaw`SELECT 1`;
      return { key: 'database', label: 'Database', status: 'OK', detail: 'Reachable', latencyMs: Date.now() - start };
    } catch (err) {
      return { key: 'database', label: 'Database', status: 'CRITICAL', detail: err instanceof Error ? err.message : 'Unreachable', latencyMs: null };
    }
  }

  checkJobs(): HealthCheckResult {
    const { jobs } = this.jobs.status();
    const failing = jobs.filter((j) => j.lastOk === false);
    if (failing.length === 0) return { key: 'jobs', label: 'Scheduled jobs', status: 'OK', detail: 'All jobs last ran successfully' };
    return {
      key: 'jobs',
      label: 'Scheduled jobs',
      status: 'CRITICAL',
      detail: `${failing.length} job(s) failing: ${failing.map((j) => `${j.name} (${j.lastError ?? 'unknown error'})`).join('; ')}`
    };
  }

  async checkSync(): Promise<HealthCheckResult> {
    const metrics = await this.sync.getSyncMetrics();
    if (metrics.events24h === 0) return { key: 'sync', label: 'Sync', status: 'OK', detail: 'No sync activity in the last 24h to measure' };
    if (metrics.successRatePercent < 70) {
      return { key: 'sync', label: 'Sync', status: 'CRITICAL', detail: `Success rate ${metrics.successRatePercent}% over the last 24h (${metrics.failures24h} failures)` };
    }
    if (metrics.successRatePercent < 90) {
      return { key: 'sync', label: 'Sync', status: 'WARNING', detail: `Success rate ${metrics.successRatePercent}% over the last 24h` };
    }
    return { key: 'sync', label: 'Sync', status: 'OK', detail: `Success rate ${metrics.successRatePercent}% over the last 24h` };
  }

  async checkPayments(): Promise<HealthCheckResult> {
    const since = new Date(Date.now() - 60 * 60 * 1000);
    const [succeeded, failed] = await Promise.all([
      this.prisma.platformDb.paymentTransaction.count({ where: { status: 'SUCCESS', createdAt: { gte: since } } }),
      this.prisma.platformDb.paymentTransaction.count({ where: { status: 'FAILED', createdAt: { gte: since } } })
    ]);
    const total = succeeded + failed;
    // Below a minimum volume, a 100% failure rate on 1-2 attempts is noise, not a gateway outage.
    if (total < 5) return { key: 'payments', label: 'Payments', status: 'OK', detail: `${total} attempt(s) in the last hour -- too few to judge` };
    const failureRate = Math.round((failed / total) * 100);
    if (failureRate > 50) return { key: 'payments', label: 'Payments', status: 'CRITICAL', detail: `${failureRate}% of ${total} payment attempts failed in the last hour` };
    if (failureRate > 25) return { key: 'payments', label: 'Payments', status: 'WARNING', detail: `${failureRate}% of ${total} payment attempts failed in the last hour` };
    return { key: 'payments', label: 'Payments', status: 'OK', detail: `${failureRate}% of ${total} payment attempts failed in the last hour` };
  }

  async checkDisk(): Promise<HealthCheckResult> {
    try {
      const stats = await statfs(process.cwd());
      const total = Number(stats.blocks) * Number(stats.bsize);
      const free = Number(stats.bavail) * Number(stats.bsize);
      if (total <= 0) return { key: 'disk', label: 'Disk space', status: 'OK', detail: 'Unable to determine disk size on this platform' };
      const freePercent = Math.round((free / total) * 100);
      const detail = `${freePercent}% free (${(free / 1024 / 1024 / 1024).toFixed(1)} GB of ${(total / 1024 / 1024 / 1024).toFixed(1)} GB)`;
      if (freePercent < 10) return { key: 'disk', label: 'Disk space', status: 'CRITICAL', detail };
      if (freePercent < 20) return { key: 'disk', label: 'Disk space', status: 'WARNING', detail };
      return { key: 'disk', label: 'Disk space', status: 'OK', detail };
    } catch (err) {
      // Not every platform/filesystem supports statfs -- a check that can't run is reported as
      // OK (nothing known to alert on), not CRITICAL (which would be a false alarm).
      return { key: 'disk', label: 'Disk space', status: 'OK', detail: `Could not check: ${err instanceof Error ? err.message : 'unsupported on this platform'}` };
    }
  }

  async runChecks(): Promise<HealthCheckResult[]> {
    const [db, sync, payments, disk] = await Promise.all([this.checkDatabase(), this.checkSync(), this.checkPayments(), this.checkDisk()]);
    return [db, this.checkJobs(), sync, payments, disk];
  }

  /** Runs every check and opens/updates/resolves the matching SYSTEM incident for each. Safe to
   *  run as often as you like: openOrUpdate/autoResolve are both idempotent per checkKey. */
  async runChecksAndOpenIncidents() {
    const results = await this.runChecks();
    let opened = 0;
    let resolved = 0;
    for (const r of results) {
      if (r.status === 'OK') {
        if (await this.incidents.autoResolve(r.key, `${r.label} is healthy again: ${r.detail}`)) resolved += 1;
      } else {
        await this.incidents.openOrUpdate(r.key, `${r.label} issue detected`, r.status === 'CRITICAL' ? 'CRITICAL' : 'MINOR', r.detail);
        opened += 1;
      }
    }
    return { checked: results.length, opened, resolved, results };
  }

  async check() {
    const checks = await this.runChecks();
    // checks[0] is checkDatabase()'s own result (see runChecks()'s return order below) -- it
    // already carries latencyMs at runtime, just not in the narrower HealthCheckResult[] type
    // this array is typed as. Reading it here instead of calling checkDatabase() a second time
    // avoids a second SELECT 1 round-trip on every /system-health request for no new information.
    const db = checks[0] as HealthCheckResult & { latencyMs: number | null };
    return {
      api: 'UP' as const,
      database: db.status === 'OK' ? ('UP' as const) : ('DOWN' as const),
      databaseLatencyMs: db.latencyMs,
      uptimeSeconds: Math.round((Date.now() - START_TIME) / 1000),
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      arch: process.arch,
      platform: process.platform,
      checks
    };
  }
}
