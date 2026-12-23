import { BadRequestException, Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { PlatformUser } from '@prisma/client';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { PlatformNotificationsService } from './platform-notifications.service';
import type { PlatformRoleName } from '../../common/rbac/access';

@Controller('api/v1/platform/notifications')
@UseGuards(PlatformAuthGuard)
export class PlatformNotificationsController {
  constructor(private readonly notifications: PlatformNotificationsService) {}

  @Get()
  list(
    @CurrentPlatformUser() actor: PlatformUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('unread') unread?: string,
    @Query('severity') severity?: string,
    @Query('type') type?: string,
    @Query('restaurantId') restaurantId?: string,
    @Query('includeResolved') includeResolved?: string
  ) {
    return this.notifications.list(actor.id, actor.role as PlatformRoleName | null, { page, pageSize, unread, severity, type, restaurantId, includeResolved });
  }

  @Get('unread-count')
  unreadCount(@CurrentPlatformUser() actor: PlatformUser) {
    return this.notifications.unreadCount(actor.id, actor.role as PlatformRoleName | null);
  }

  @Post('read-all')
  readAll(@CurrentPlatformUser() actor: PlatformUser, @Body() body?: { restaurantId?: string }) {
    return this.notifications.markAllRead(actor.id, actor.role as PlatformRoleName | null, body?.restaurantId);
  }

  @Post(':id/read')
  read(@CurrentPlatformUser() actor: PlatformUser, @Param('id') id: string) {
    return this.notifications.markRead(actor.id, actor.role as PlatformRoleName | null, id);
  }

  @Post(':id/snooze')
  snooze(@CurrentPlatformUser() actor: PlatformUser, @Param('id') id: string, @Body() body: { days?: number }) {
    const days = Number(body?.days);
    if (!Number.isFinite(days) || days <= 0 || days > 30) throw new BadRequestException('days must be between 1 and 30');
    const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    return this.notifications.snooze(actor.id, actor.role as PlatformRoleName | null, id, until);
  }
}
