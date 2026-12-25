import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuditActorType } from '@prisma/client';
import { AuditQueryService } from './audit-query.service';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';

const VALID_ACTOR_TYPES = new Set<string>(Object.values(AuditActorType));

@Controller('api/v1/audit-logs')
@UseGuards(PlatformAuthGuard)
export class AuditQueryController {
  constructor(private readonly auditQuery: AuditQueryService) {}

  @Get()
  list(
    @Query('actorType') actorType?: string,
    @Query('restaurantId') restaurantId?: string,
    @Query('category') category?: string,
    @Query('action') action?: string,
    @Query('since') since?: string,
    @Query('until') until?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '25'
  ) {
    const since_ = since ? new Date(since) : undefined;
    const until_ = until ? new Date(until) : undefined;
    const actorTypes = actorType ? actorType.split(',').filter(Boolean) : undefined;
    // Code-quality review finding: an invalid value here used to reach Prisma unvalidated and
    // surface as a raw 500 instead of a clean 400.
    if (actorTypes?.some((t) => !VALID_ACTOR_TYPES.has(t))) {
      throw new BadRequestException(`actorType must be one of: ${[...VALID_ACTOR_TYPES].join(', ')}`);
    }
    return this.auditQuery.query({
      actorType: actorTypes as AuditActorType[] | undefined,
      restaurantId,
      category,
      action,
      since: since_ && !Number.isNaN(since_.getTime()) ? since_ : undefined,
      until: until_ && !Number.isNaN(until_.getTime()) ? until_ : undefined,
      page: Math.max(1, Number(page) || 1),
      limit: Math.min(100, Math.max(1, Number(limit) || 25))
    });
  }

  @Get('categories')
  categories() {
    return this.auditQuery.distinctCategories();
  }
}
