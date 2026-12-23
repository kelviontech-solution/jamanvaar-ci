import { Injectable } from '@nestjs/common';
import { AuditActorType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface AuditQueryFilters {
  /** One actor type, or several (an OR) — e.g. ['PLATFORM', 'TENANT'] for "team actions", excluding SYSTEM noise. */
  actorType?: AuditActorType[];
  restaurantId?: string;
  category?: string;
  action?: string;
  /** createdAt >= since (inclusive), e.g. the start of "today" in the caller's view. */
  since?: Date;
  /** createdAt <= until (inclusive). */
  until?: Date;
  page: number;
  limit: number;
}

@Injectable()
export class AuditQueryService {
  constructor(private readonly prisma: PrismaService) {}

  // AuditLog carries no RLS in this phase (see schema.prisma comment) — a
  // plain query is correct here, matching the model's platform-readable design.
  async query(filters: AuditQueryFilters) {
    const where = {
      ...(filters.actorType?.length ? { actorType: { in: filters.actorType } } : {}),
      ...(filters.restaurantId ? { restaurantId: filters.restaurantId } : {}),
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.action ? { action: { contains: filters.action, mode: 'insensitive' as const } } : {}),
      ...(filters.since || filters.until
        ? { createdAt: { ...(filters.since ? { gte: filters.since } : {}), ...(filters.until ? { lte: filters.until } : {}) } }
        : {})
    };

    const [rows, total] = await Promise.all([
      this.prisma.platformDb.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (filters.page - 1) * filters.limit,
        take: filters.limit
      }),
      this.prisma.platformDb.auditLog.count({ where })
    ]);

    const enrichedRows = await this.enrichRows(rows);
    return { rows: enrichedRows, total, page: filters.page, limit: filters.limit };
  }

  // security-audit: the raw row only carried actorId/restaurantId (opaque UUIDs) -- an
  // operator reviewing the trail had to separately look each one up to know who did
  // something or to which restaurant. Batch-resolves the names in one extra round trip
  // per entity kind, not one query per row.
  private async enrichRows<T extends { actorType: AuditActorType; actorId: string | null; restaurantId: string | null }>(
    rows: T[]
  ): Promise<Array<T & { actorName?: string; actorRole?: string; restaurantName?: string }>> {
    const platformActorIds = [...new Set(rows.filter((r) => r.actorType === 'PLATFORM' && r.actorId).map((r) => r.actorId as string))];
    const tenantActorIds = [...new Set(rows.filter((r) => r.actorType === 'TENANT' && r.actorId).map((r) => r.actorId as string))];
    const restaurantIds = [...new Set(rows.filter((r) => r.restaurantId).map((r) => r.restaurantId as string))];

    const [platformUsers, tenantUsers, restaurants] = await Promise.all([
      platformActorIds.length
        ? this.prisma.platformDb.platformUser.findMany({ where: { id: { in: platformActorIds } }, select: { id: true, fullName: true, role: true } })
        : Promise.resolve([]),
      tenantActorIds.length
        ? this.prisma.platformDb.user.findMany({ where: { id: { in: tenantActorIds } }, select: { id: true, fullName: true, role: true } })
        : Promise.resolve([]),
      restaurantIds.length
        ? this.prisma.platformDb.restaurant.findMany({ where: { id: { in: restaurantIds } }, select: { id: true, name: true } })
        : Promise.resolve([])
    ]);

    const platformById = new Map(platformUsers.map((u) => [u.id, u]));
    const tenantById = new Map(tenantUsers.map((u) => [u.id, u]));
    const restaurantById = new Map(restaurants.map((r) => [r.id, r.name]));

    return rows.map((row) => {
      const actor = row.actorType === 'PLATFORM' ? platformById.get(row.actorId ?? '') : row.actorType === 'TENANT' ? tenantById.get(row.actorId ?? '') : undefined;
      return {
        ...row,
        actorName: actor?.fullName,
        actorRole: actor?.role,
        restaurantName: row.restaurantId ? restaurantById.get(row.restaurantId) : undefined
      };
    });
  }

  distinctCategories() {
    return this.prisma.platformDb.auditLog.findMany({
      distinct: ['category'],
      select: { category: true },
      orderBy: { category: 'asc' }
    });
  }
}
