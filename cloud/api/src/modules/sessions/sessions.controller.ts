import { Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { PlatformUser } from '@prisma/client';
import { PlatformAuthGuard, RecentPlatformLogin } from '../../common/guards/platform-auth.guard';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';
import { CurrentPlatformSession } from '../../common/decorators/current-platform-session.decorator';
import { describeDevice } from '../../common/security/user-agent';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PlatformAuthService } from '../platform-auth/platform-auth.service';

/**
 * "Sessions" = this user's logins. A login renews its refresh token every ~15 minutes,
 * so the live (not rotated, not ended, not expired) token row per login IS the session:
 * one row per login, identified by its stable sessionId.
 */
@Controller('api/v1/platform/sessions')
@UseGuards(PlatformAuthGuard)
export class SessionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: PlatformAuthService,
    private readonly audit: AuditService
  ) {}

  @Get()
  async list(@CurrentPlatformUser() user: PlatformUser, @CurrentPlatformSession() currentSessionId?: string) {
    const rows = await this.prisma.platformRefreshToken.findMany({
      where: { platformUserId: user.id, revokedAt: null, terminatedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { sessionStartedAt: 'desc' }
    });
    return rows.map((r) => ({
      id: r.sessionId,
      startedAt: r.sessionStartedAt,
      lastActiveAt: r.lastUsedAt,
      expiresAt: r.expiresAt,
      device: describeDevice(r.userAgent),
      ip: r.ip,
      location: r.location,
      current: r.sessionId === currentSessionId
    }));
  }

  private teamScope(actor: PlatformUser) {
    if (actor.role !== 'PLATFORM_OWNER') throw new ForbiddenException('Platform Owner access required');
    return {
      platformUserId: { not: actor.id },
      platformUser: { role: { not: 'PLATFORM_OWNER' as const } },
      revokedAt: null, terminatedAt: null, expiresAt: { gt: new Date() }
    };
  }

  @Get('team')
  async team(@CurrentPlatformUser() actor: PlatformUser) {
    const rows = await this.prisma.platformRefreshToken.findMany({
      where: this.teamScope(actor),
      select: {
        sessionId: true, userAgent: true, lastUsedAt: true,
        platformUser: { select: { fullName: true, role: true } }
      },
      orderBy: { lastUsedAt: 'desc' }
    });
    return rows.map(r => ({
      id: r.sessionId, name: r.platformUser.fullName, role: r.platformUser.role,
      device: describeDevice(r.userAgent), lastActiveAt: r.lastUsedAt
    }));
  }

  @Delete('team/:id')
  @RecentPlatformLogin()
  async revokeTeam(@Param('id') id: string, @CurrentPlatformUser() actor: PlatformUser) {
    const session = await this.prisma.platformRefreshToken.findFirst({
      where: { ...this.teamScope(actor), sessionId: id },
      select: { platformUserId: true, userAgent: true }
    });
    if (!session) throw new NotFoundException('Active team session not found');
    await this.auth.terminateSessions({ sessionId: id, platformUserId: session.platformUserId });
    await this.audit.log({
      actorType: 'PLATFORM', actorId: actor.id, category: 'AUTH',
      action: 'PLATFORM_TEAM_SESSION_REVOKED',
      details: { targetUserId: session.platformUserId, device: describeDevice(session.userAgent) }
    });
    return { success: true };
  }

  @Post('revoke-others')
  async revokeOthers(@CurrentPlatformUser() user: PlatformUser, @CurrentPlatformSession() currentSessionId?: string) {
    const revoked = await this.auth.terminateSessions({ platformUserId: user.id, exceptSessionId: currentSessionId });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: user.id,
      action: 'PLATFORM_SESSIONS_REVOKED_OTHERS',
      category: 'AUTH',
      details: { revoked }
    });
    return { success: true, revoked };
  }

  @Delete(':id')
  async revoke(@Param('id') id: string, @CurrentPlatformUser() user: PlatformUser, @CurrentPlatformSession() currentSessionId?: string) {
    const session = await this.prisma.platformRefreshToken.findFirst({
      where: { sessionId: id, platformUserId: user.id, terminatedAt: null }
    });
    if (!session) throw new NotFoundException('Session not found');

    await this.auth.terminateSessions({ sessionId: id });
    await this.audit.log({
      actorType: 'PLATFORM',
      actorId: user.id,
      action: 'PLATFORM_SESSION_REVOKED',
      category: 'AUTH',
      details: { sessionId: id, device: describeDevice(session.userAgent), ip: session.ip, wasCurrent: id === currentSessionId }
    });
    return { success: true, current: id === currentSessionId };
  }
}
