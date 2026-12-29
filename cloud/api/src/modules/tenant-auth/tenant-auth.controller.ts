import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
  UsePipes
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { User } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { displayScaleSchema } from './dto/display-scale.dto';
import { tableServiceSchema } from './dto/table-service.dto';
import { TenantAuthService } from './tenant-auth.service';
import {
  createTenantStaffUserSchema,
  setInitialPasswordSchema,
  activateOwnerSchema,
  ActivateOwnerDto,
  forgotPasswordSchema,
  resetPasswordSchema,
  setTenantUserStatusSchema,
  tenantChangePasswordSchema,
  requestRecoveryEmailSchema,
  confirmRecoveryEmailSchema,
  tenantLoginSchema,
  activateDeviceSchema,
  tenantRefreshSchema,
  loginOwnerSchema,
  forgotPasswordOwnerSchema,
  resetPasswordOwnerSchema,
  verifyPasswordResetOwnerSchema,
  VerifyPasswordResetOwnerDto,
  TenantLoginDto,
  ActivateDeviceDto,
  TenantRefreshDto,
  LoginOwnerDto,
  ForgotPasswordOwnerDto,
  ResetPasswordOwnerDto,
  releaseDeviceSchema
} from './dto/login.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PrismaService } from '../../prisma/prisma.service';
import { readActivePlatformNotice } from '../../common/platform-notice';
import { TenantAuthGuard } from '../../common/guards/tenant-auth.guard';
import { CurrentTenantUser } from '../../common/decorators/current-tenant-user.decorator';
import { CurrentTenantDeviceId } from '../../common/decorators/current-tenant-device-id.decorator';
import { DevicesService } from '../devices/devices.service';
import { PublicAuthThrottle, TenantRefreshThrottle } from '../../common/throttle';
import { z } from 'zod';
import { FirstLoginService } from '../first-login/first-login.service';
import { strongPassword } from '../../common/validation/password';

const REFRESH_COOKIE = 'jamanvaar_tenant_refresh';
const ADMIN_REFRESH_COOKIE = 'jamanvaar_admin_refresh';

@Controller('api/v1/tenant-auth')
export class TenantAuthController {
  constructor(
    private readonly authService: TenantAuthService,
    private readonly config: ConfigService,
    private readonly firstLogin: FirstLoginService
  ) {}

  private setRefreshCookie(res: Response, token: string, expiresAt: Date, adminSession = false) {
    res.cookie(adminSession ? ADMIN_REFRESH_COOKIE : REFRESH_COOKIE, token, {
      httpOnly: true,
      secure: this.config.get('NODE_ENV') === 'production',
      sameSite: 'lax',
      expires: expiresAt,
      path: '/api/v1/tenant-auth'
    });
  }

  @Post('complete-first-login')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(z.object({ setupToken: z.string().min(20).max(4096), newPassword: strongPassword }).strict()))
  async completeFirstLogin(@Body() body: { setupToken: string; newPassword: string }) {
    return this.firstLogin.complete(body.setupToken, body.newPassword);
  }

  @Post('set-initial-password')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(setInitialPasswordSchema))
  async setInitialPassword(
    @Body() body: { restaurantId: string; email: string; activationToken: string; newPassword: string }
  ) {
    await this.authService.setInitialPassword(body.restaurantId, body.email, body.activationToken, body.newPassword);
    return { success: true };
  }

  /** First-time activation by Restaurant ID and the invitation token from the owner's welcome email. */
  @Post('activate-owner')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(activateOwnerSchema))
  async activateOwner(@Body() body: ActivateOwnerDto) {
    await this.authService.activateOwner(body);
    return { success: true };
  }

  /** "Forgot password", step 1 (BUG-142). Always the same answer, so it cannot be used to find out who has an account. */
  @Post('recover-restaurant-id')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(z.object({email: z.string().trim().email().max(254)}).strict()))
  async recoverRestaurantId(@Body() body: {email: string}) { return this.authService.recoverRestaurantId(body.email); }

  @Post('forgot-password')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(forgotPasswordSchema))
  async forgotPassword(@Body() body: { restaurantId: string; email: string }) {
    await this.authService.requestPasswordReset(body.restaurantId, body.email);
    return { success: true, message: 'If that email belongs to an account, a 6-digit code has been sent to it.' };
  }

  /** "Forgot password", step 2: the emailed code and the new password. */
  @Post('reset-password')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(resetPasswordSchema))
  async resetPassword(@Body() body: { restaurantId: string; email: string; otp: string; newPassword: string }) {
    await this.authService.resetPassword(body.restaurantId, body.email, body.otp, body.newPassword);
    return { success: true };
  }

  /** Restaurant-code forgot-password, step 1 (spec section 6/34): resolves the code to the owner and masks their email for display. */
  @Post('forgot-password-owner')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(forgotPasswordOwnerSchema))
  async forgotPasswordOwner(@Body() body: ForgotPasswordOwnerDto) {
    return this.authService.forgotPasswordOwner(body);
  }

  /** Verify the email code before asking the owner to choose a password. */
  @Post('verify-password-reset-owner')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(verifyPasswordResetOwnerSchema))
  async verifyPasswordResetOwner(@Body() body: VerifyPasswordResetOwnerDto) {
    return this.authService.verifyPasswordResetOwner(body, body.otp);
  }

  @Post('reset-password-owner')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(resetPasswordOwnerSchema))
  async resetPasswordOwner(@Body() body: ResetPasswordOwnerDto) {
    await this.authService.resetPasswordOwner(body, body.otp ?? '', body.newPassword, body.resetToken);
    return { success: true };
  }

  @Post('login')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(tenantLoginSchema))
  async login(
    @Body() body: TenantLoginDto,
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.authService.login(body);
    if (result.status === 'LOGIN_SUCCESS') {
      this.setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt, body.deviceType === 'POS_ADMIN');
      if (body.returnRefreshToken) {
        return { ...result, refreshToken: result.refreshToken, refreshTokenExpiresAt: result.refreshTokenExpiresAt };
      }
      const { refreshToken, refreshTokenExpiresAt, ...withoutRefreshToken } = result;
      return withoutRefreshToken;
    }
    return result;
  }

  @Post('login-owner')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(loginOwnerSchema))
  async loginOwner(
    @Body() body: LoginOwnerDto,
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.authService.loginOwner(body);
    if (result.status === 'LOGIN_SUCCESS') {
      this.setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt, body.deviceType === 'POS_ADMIN');
      if (body.returnRefreshToken) {
        return { ...result, refreshToken: result.refreshToken, refreshTokenExpiresAt: result.refreshTokenExpiresAt };
      }
      const { refreshToken, refreshTokenExpiresAt, ...withoutRefreshToken } = result;
      return withoutRefreshToken;
    }
    return result;
  }

  @Post('activate-device')
  @HttpCode(200)
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(activateDeviceSchema))
  async activateDevice(
    @Body() body: ActivateDeviceDto,
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.authService.activateDevice(body);
    if (result.status === 'PASSWORD_CHANGE_REQUIRED') return result;
    this.setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt, body.deviceType === 'POS_ADMIN');
    return result;
  }

  @Post('refresh')
  @HttpCode(200)
  @TenantRefreshThrottle()
  @UsePipes(new ZodValidationPipe(tenantRefreshSchema))
  async refresh(
    @Req() req: Request,
    @Body() body: TenantRefreshDto,
    @Res({ passthrough: true }) res: Response
  ) {
    const usesBody = req.headers['x-refresh-transport'] === 'body';
    const adminSession = req.headers['x-admin-session'] === '1';
    const migratedAdminCookie = adminSession && !req.cookies?.[ADMIN_REFRESH_COOKIE] && Boolean(req.cookies?.[REFRESH_COOKIE]);
    const refreshToken = usesBody ? body.refreshToken : req.cookies?.[adminSession ? ADMIN_REFRESH_COOKIE : REFRESH_COOKIE] ?? (adminSession ? req.cookies?.[REFRESH_COOKIE] : undefined) ?? body.refreshToken;
    if (!refreshToken) {
      throw new UnauthorizedException('Missing refresh token');
    }
    const result = await this.authService.refresh(refreshToken, req.headers['x-admin-user-active'] === '1', adminSession);
    if (!usesBody) {
      this.setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt, adminSession);
      if (migratedAdminCookie) res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/tenant-auth' });
    }
    if (body.refreshToken) {
      return { accessToken: result.accessToken, user: result.user, refreshToken: result.refreshToken, refreshTokenExpiresAt: result.refreshTokenExpiresAt };
    }
    return { accessToken: result.accessToken, user: result.user };
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(TenantAuthGuard)
  async logout(
    @Req() req: Request,
    @Body() body: { refreshToken?: string },
    @Res({ passthrough: true }) res: Response,
    @CurrentTenantUser() user: User
  ) {
    const cookieName = req.headers['x-admin-session'] === '1' ? ADMIN_REFRESH_COOKIE : REFRESH_COOKIE;
    const refreshToken = req.headers['x-refresh-transport'] === 'body' ? body?.refreshToken : req.cookies?.[cookieName] ?? body?.refreshToken;
    if (refreshToken) {
      await this.authService.logout(refreshToken, user.restaurantId, user.id);
    }
    res.clearCookie(cookieName, { path: '/api/v1/tenant-auth' });
    return { success: true };
  }
}

/** GET /api/v1/tenant/me + entitlements — the tenant-side counterpart of PlatformMeController. */
@Controller('api/v1/tenant')
@UseGuards(TenantAuthGuard)
export class TenantMeController {
  constructor(
    private readonly authService: TenantAuthService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly devices: DevicesService
  ) {}

  @Get('me')
  me(@CurrentTenantUser() user: User) {
    return {
      id: user.id,
      restaurantId: user.restaurantId,
      branchId: user.branchId,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      status: user.status,
      // #16: the pending (unverified) address is never exposed -- only whether a verified one exists.
      recoveryEmail: user.recoveryEmailVerifiedAt ? user.recoveryEmail : null,
      recoveryEmailPending: !!user.recoveryEmailOtpHash
    };
  }

  @Get('me/kiosk-setup')
  async kioskSetup(@CurrentTenantUser() user: User) {
    if (user.role !== 'OWNER' && user.role !== 'MANAGER') throw new ForbiddenException('Only an owner or manager can set up kiosks.');
    const restaurant = await this.prisma.runAsTenant(user.restaurantId, tx => tx.restaurant.findUniqueOrThrow({where:{id:user.restaurantId},select:{restaurantCode:true,name:true}}));
    let kioskWebUrl: string | null = null;
    const configured = this.config.get<string>('KIOSK_WEB_URL');
    const base = configured || this.config.get<string>('QR_ORDER_BASE_URL');
    try {
      if (base) {
        const url = configured ? new URL(base) : new URL('/kiosk/',base);
        if (!url.username && !url.password && (url.protocol === 'https:' || (this.config.get('NODE_ENV') !== 'production' && url.protocol === 'http:'))) {
          url.search = ''; url.hash = ''; kioskWebUrl = url.href;
        }
      }
    } catch { /* No public launch address configured; the installed kiosk remains available. */ }
    return {...restaurant,kioskWebUrl};
  }

  /** The default display size for this restaurant's terminals (BUG-008). */
  @Get('me/display')
  async display(@CurrentTenantUser() user: User) {
    const restaurant = await this.prisma.runAsTenant(user.restaurantId, (tx) =>
      tx.restaurant.findUniqueOrThrow({ where: { id: user.restaurantId }, select: { displayScalePercent: true } })
    );
    return { displayScalePercent: restaurant.displayScalePercent };
  }

  /** Owner or manager: change it. Terminals pick it up with their next heartbeat. */
  @Patch('me/display')
  @UsePipes(new ZodValidationPipe(displayScaleSchema))
  async setDisplay(@Body() body: ReturnType<typeof displayScaleSchema.parse>, @CurrentTenantUser() user: User) {
    if (user.role !== 'OWNER' && user.role !== 'MANAGER') {
      throw new ForbiddenException('Only an owner or manager can change the display size.');
    }
    const updated = await this.prisma.runAsTenant(user.restaurantId, (tx) =>
      tx.restaurant.update({ where: { id: user.restaurantId }, data: { displayScalePercent: body.displayScalePercent }, select: { displayScalePercent: true } })
    );
    await this.audit.log({
      actorType: 'TENANT',
      actorId: user.id,
      restaurantId: user.restaurantId,
      action: 'DISPLAY_SCALE_CHANGED',
      category: 'SETTINGS',
      details: { displayScalePercent: body.displayScalePercent }
    });
    return { displayScalePercent: updated.displayScalePercent };
  }

  /** Who serves table orders, for every kitchen screen of this restaurant. */
  @Get('me/table-service')
  async tableService(@CurrentTenantUser() user: User) {
    return this.prisma.runAsTenant(user.restaurantId, (tx) =>
      tx.restaurant.findUniqueOrThrow({ where: { id: user.restaurantId }, select: { captainServesTables: true } })
    );
  }

  /** Owner or manager: change it. Kitchen screens pick it up with their next heartbeat. */
  @Patch('me/table-service')
  @UsePipes(new ZodValidationPipe(tableServiceSchema))
  async setTableService(@Body() body: ReturnType<typeof tableServiceSchema.parse>, @CurrentTenantUser() user: User) {
    if (user.role !== 'OWNER' && user.role !== 'MANAGER') {
      throw new ForbiddenException('Only an owner or manager can change who serves tables.');
    }
    const updated = await this.prisma.runAsTenant(user.restaurantId, (tx) =>
      tx.restaurant.update({ where: { id: user.restaurantId }, data: { captainServesTables: body.captainServesTables }, select: { captainServesTables: true } })
    );
    await this.audit.log({
      actorType: 'TENANT',
      actorId: user.id,
      restaurantId: user.restaurantId,
      action: 'TABLE_SERVICE_CHANGED',
      category: 'SETTINGS',
      details: { captainServesTables: body.captainServesTables }
    });
    return updated;
  }

  @Get('me/entitlements')
  entitlements(@CurrentTenantUser() user: User) {
    return this.authService.getEntitlements(user.restaurantId);
  }

  /** Which AppCodes (POS_ADMIN, KIOSK_ADMIN, ...) this restaurant has enabled right now — used by a terminal's own admin console to gate its nav. */
  @Get('me/applications')
  myApplications(@CurrentTenantUser() user: User) {
    return this.authService.getMyApplications(user.restaurantId);
  }

  @Patch('me/password')
  @UsePipes(new ZodValidationPipe(tenantChangePasswordSchema))
  async changePassword(
    @Body() body: ReturnType<typeof tenantChangePasswordSchema.parse>,
    @CurrentTenantUser() user: User
  ) {
    await this.authService.changePassword(user, body.currentPassword, body.newPassword);
    return { success: true };
  }

  /** #16: step 1 -- sends a verification code to the proposed recovery mailbox. */
  @Post('me/recovery-email')
  @UsePipes(new ZodValidationPipe(requestRecoveryEmailSchema))
  async requestRecoveryEmail(
    @Body() body: ReturnType<typeof requestRecoveryEmailSchema.parse>,
    @CurrentTenantUser() user: User
  ) {
    await this.authService.requestRecoveryEmailVerification(user, body.recoveryEmail);
    return { success: true };
  }

  /** #16: step 2 -- the code from that email confirms the owner actually controls the mailbox. */
  @Post('me/recovery-email/confirm')
  @UsePipes(new ZodValidationPipe(confirmRecoveryEmailSchema))
  async confirmRecoveryEmail(
    @Body() body: ReturnType<typeof confirmRecoveryEmailSchema.parse>,
    @CurrentTenantUser() user: User
  ) {
    await this.authService.confirmRecoveryEmail(user, body.otp);
    return { success: true };
  }

  /** #16: removes a verified (or still-pending) recovery email. */
  @Post('me/recovery-email/clear')
  async clearRecoveryEmail(@CurrentTenantUser() user: User) {
    await this.authService.clearRecoveryEmail(user);
    return { success: true };
  }

  /** Every login this restaurant has (owner + any self-service staff/device logins). */
  @Get('me/users')
  listUsers(@CurrentTenantUser() user: User) {
    return this.authService.listUsers(user.restaurantId);
  }

  /** Owner-only: generate an id + password login for another app/device (Captain, etc.) — shown once. */
  @Post('me/users')
  @UsePipes(new ZodValidationPipe(createTenantStaffUserSchema))
  createUser(
    @Body() body: ReturnType<typeof createTenantStaffUserSchema.parse>,
    @CurrentTenantUser() user: User
  ) {
    return this.authService.createStaffUser(user, body);
  }

  /** Owner-only: disable/re-enable a login this restaurant issued. */
  @Patch('me/users/:id/status')
  @UsePipes(new ZodValidationPipe(setTenantUserStatusSchema))
  setUserStatus(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof setTenantUserStatusSchema.parse>,
    @CurrentTenantUser() user: User
  ) {
    return this.authService.setUserStatus(user, id, body.status);
  }

  /** This restaurant's own POS/KDS/Captain/Kiosk/Restaurant Admin devices — "My Terminals". */
  @Get('me/devices')
  async listDevices(@CurrentTenantUser() user: User) {
    return { devices: await this.devices.listForTenant(user.restaurantId) };
  }

  /**
   * Owner/manager self-service release (design:
   * docs/superpowers/specs/2026-12-22-terminal-login-and-rebinding-design.md): frees this
   * restaurant's own device so any restaurant's activation key can claim it next, without
   * Super Admin. Never another restaurant's device, and never a STAFF/ACCOUNTANT login.
   *
   * POS audit follow-up #2: a reason is required, not just the owner/manager credential this
   * was already gated behind — "why" belongs in the audit trail next to "who" and "when".
   */
  @Patch('me/devices/:id/release')
  @UsePipes(new ZodValidationPipe(releaseDeviceSchema))
  releaseDevice(
    @Param('id') id: string,
    @Body() body: ReturnType<typeof releaseDeviceSchema.parse>,
    @CurrentTenantUser() user: User,
    @CurrentTenantDeviceId() requestingDeviceId: string | undefined
  ) {
    if (user.role !== 'OWNER' && user.role !== 'MANAGER') {
      throw new ForbiddenException('Only an owner or manager can release a terminal.');
    }
    return this.devices.releaseForTenant(user.restaurantId, id, user, body.reason, requestingDeviceId);
  }
}

/**
 * Deliberately unguarded: a platform-wide maintenance message is not restaurant- or user-specific
 * and carries nothing sensitive (the same content every device already receives over its own
 * heartbeat, which needs only a device token). This used to live on TenantMeController, behind
 * TenantAuthGuard -- requiring a live owner/manager session just to poll a public announcement.
 * Confirmed live: Restaurant Admin's fast poll (every 60s, independent of the heartbeat cadence)
 * went silent the moment that session token expired or nobody was actively signed in, so the
 * notice only ever caught up on the next (slower) heartbeat instead.
 */
@Controller('api/v1/tenant')
export class PublicPlatformNoticeController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('platform-notice')
  async platformNotice() {
    // Only Restaurant Admin polls this endpoint, so a targeted announcement is resolved as if for
    // a POS_ADMIN-typed device -- matching what that same restaurant's devices get over heartbeat.
    return { notice: await readActivePlatformNotice(this.prisma, new Date(), 'POS_ADMIN') };
  }
}
