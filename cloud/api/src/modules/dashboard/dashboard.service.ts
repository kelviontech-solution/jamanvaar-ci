import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { healthWhere } from '../../common/device-health';
import { ReportsService } from '../reports/reports.service';

const PROCESS_START_TIME = Date.now();

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary() {
    return this.prisma.runAsPlatform(async (tx) => {
      const now = new Date();
      const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

      // Measure database latency and check pool activity
      let dbStatus: 'HEALTHY' | 'DOWN' = 'HEALTHY';
      let dbLatency = 1;
      let dbActiveConns = 1;
      try {
        const start = Date.now();
        const res: any = await tx.$queryRaw`
          SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::int as conns
        `;
        dbLatency = Math.max(1, Date.now() - start);
        if (res && res[0]) {
          dbActiveConns = Number(res[0].conns) || 1;
        }
      } catch {
        dbStatus = 'DOWN';
      }

      const [
        totalRestaurants,
        activeRestaurants,
        suspendedRestaurants,
        trialRestaurants,
        totalBranches,
        activeSubscriptions,
        trialSubscriptions,
        expiringSubscriptions,
        registeredDevices,
        onlineDevices,
        newRestaurantsThisMonth,
        recentActivity,
        activeSubsWithPlan,
        planCounts,
        pendingInvoicesCount,
        overdueInvoicesCount,
        pendingInvoicesData,
        syncEvents24h,
        syncFailures24h,
        pendingConflicts,
        totalBackups,
        completedBackups,
        failedBackups,
        lastBackup,
        deviceTypesData
      ] = await Promise.all([
        tx.restaurant.count({ where: { deletedAt: null } }),
        tx.restaurant.count({ where: { deletedAt: null, status: 'ACTIVE' } }),
        tx.restaurant.count({ where: { deletedAt: null, status: 'SUSPENDED' } }),
        tx.subscription.count({ where: { status: 'TRIAL' } }),
        tx.branch.count(),
        tx.subscription.count({ where: { status: 'ACTIVE' } }),
        tx.subscription.count({ where: { status: 'TRIAL' } }),
        tx.subscription.count({
          where: { status: 'ACTIVE', expiresAt: { lte: thirtyDaysFromNow } }
        }),
        tx.device.count(),
        tx.device.count({ where: healthWhere('online') }),
        tx.restaurant.count({ where: { deletedAt: null, createdAt: { gte: startOfMonth } } }),
        tx.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 15 }),
        // MRR: same definition ReportsService.getSummary()/getMargins() use (security-audit high
        // #7) -- ACTIVE + PAST_DUE (a late-paying subscriber is still a subscriber), annual plans
        // normalized to their monthly equivalent. This used to be ACTIVE-only at flat priceMonthly,
        // which is exactly the "two different MRR numbers on two different pages" bug that fix
        // closed everywhere except here -- this page's MRR silently disagreed with Reports' MRR,
        // and the same wrong number reached the weekly digest email via DashboardService.getSummary().
        tx.subscription.findMany({
          where: { status: { in: [...ReportsService.MRR_SUBSCRIPTION_STATUSES] } },
          select: { plan: { select: { priceMonthly: true, priceYearly: true } } }
        }),
        tx.subscription.groupBy({
          by: ['planId'],
          where: { status: { in: ['ACTIVE', 'TRIAL'] } },
          _count: { _all: true }
        }),
        // Invoices and receivables
        tx.invoice.count({ where: { status: 'ISSUED' } }),
        tx.invoice.count({ where: { status: 'PAST_DUE' } }),
        tx.invoice.findMany({
          where: { status: { in: ['ISSUED', 'PAST_DUE'] } },
          select: { totalAmount: true }
        }),
        // Cloud sync engine telemetry
        tx.syncEventLog.count({ where: { timestamp: { gte: oneDayAgo } } }),
        tx.syncEventLog.count({ where: { status: 'FAILED', timestamp: { gte: oneDayAgo } } }),
        tx.syncConflict.count({ where: { resolution: 'PENDING' } }),
        // Automated backup service telemetry
        tx.backup.count(),
        tx.backup.count({ where: { status: 'COMPLETED' } }),
        tx.backup.count({ where: { status: 'FAILED' } }),
        tx.backup.findFirst({
          where: { status: 'COMPLETED' },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true }
        }),
        // Device fleet composition
        tx.device.groupBy({
          by: ['type'],
          _count: { _all: true }
        })
      ]);

      const mrrPaise = activeSubsWithPlan.reduce((sum, s) => sum + ReportsService.monthlyEquivalentPaise(s.plan), 0);
      const pendingPaise = pendingInvoicesData.reduce((sum, inv) => sum + inv.totalAmount, 0);
      const offlineDevices = Math.max(0, registeredDevices - onlineDevices);

      const plans = planCounts.length
        ? await tx.plan.findMany({ where: { id: { in: planCounts.map((p) => p.planId) } } })
        : [];
      const planDistribution = planCounts.map((pc) => ({
        planId: pc.planId,
        planName: plans.find((p) => p.id === pc.planId)?.name ?? 'Unknown plan',
        subscriptionCount: pc._count._all
      }));

      // Calculate 6-month trends from real DB timestamps
      const growthTrend: Array<{ month: string; count: number }> = [];
      const revenueTrend: Array<{ month: string; revenue: number }> = [];

      const trendStart = new Date(now.getFullYear(), now.getMonth() - 5, 1);
      const monthly = await tx.$queryRaw<Array<{ month: string; restaurants: number; revenue: number }>>`
        SELECT to_char(m.month, 'YYYY-MM') AS month,
          (SELECT count(*)::int FROM "Restaurant" r WHERE r."deletedAt" IS NULL AND r."createdAt" >= m.month AND r."createdAt" < m.month + interval '1 month') AS restaurants,
          COALESCE((SELECT sum(i."totalAmount") FROM "Invoice" i WHERE i.status = 'PAID' AND i."paidAt" >= m.month AND i."paidAt" < m.month + interval '1 month'), 0)::float8 AS revenue
        FROM generate_series(${trendStart}::timestamp, ${startOfMonth}::timestamp, interval '1 month') AS m(month)
        ORDER BY m.month`;
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const row = monthly.find((m) => m.month === key);
        const month = d.toLocaleDateString('en-IN', { month: 'short' });
        growthTrend.push({ month, count: row?.restaurants ?? 0 });
        revenueTrend.push({ month, revenue: (row?.revenue ?? 0) / 100 });
      }

      const syncSuccessRate = syncEvents24h > 0
        ? Math.round(((syncEvents24h - syncFailures24h) / syncEvents24h) * 100)
        : 100;

      const deviceTypeBreakdown = deviceTypesData.map((d) => ({
        type: d.type,
        count: d._count._all
      }));

      return {
        totalRestaurants,
        activeRestaurants,
        suspendedRestaurants,
        trialRestaurants,
        totalBranches,
        activeSubscriptions,
        trialSubscriptions,
        expiringSubscriptions,
        registeredDevices,
        onlineDevices,
        offlineDevices,
        newRestaurantsThisMonth,
        mrr: mrrPaise / 100,
        arr: activeSubsWithPlan.reduce((sum, s) => sum + ReportsService.annualValuePaise(s.plan), 0) / 100,
        pendingInvoices: pendingInvoicesCount,
        overdueInvoices: overdueInvoicesCount,
        pendingInvoiceAmount: pendingPaise / 100,
        planDistribution,
        recentActivity,
        operations: {
          platformHealth: {
            apiStatus: 'UP' as const,
            databaseStatus: dbStatus,
            databaseLatencyMs: dbLatency,
            activeConnections: dbActiveConns,
            uptimeSeconds: Math.round((Date.now() - PROCESS_START_TIME) / 1000)
          },
          syncHealth: {
            events24h: syncEvents24h,
            failures24h: syncFailures24h,
            successRatePercent: syncSuccessRate,
            pendingConflicts
          },
          backupHealth: {
            totalBackups,
            completedBackups,
            failedBackups,
            lastBackupAt: lastBackup?.createdAt ?? null
          },
          fleetHealth: {
            connectivityPercent: registeredDevices > 0 ? Math.round((onlineDevices / registeredDevices) * 100) : 100,
            byType: deviceTypeBreakdown
          }
        },
        trends: {
          growth: growthTrend,
          revenue: revenueTrend
        }
      };
    });
  }
}
