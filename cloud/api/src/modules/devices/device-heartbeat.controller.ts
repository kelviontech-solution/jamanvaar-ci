import { Body, Controller, Get, Param, Patch, Post, Put, Req, Res, UnauthorizedException, UseGuards, UsePipes } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { DeviceSyncThrottle } from '../../common/throttle';
import { Device } from '@prisma/client';
import { DevicesService } from './devices.service';
import { heartbeatSchema, restaurantIdentitySchema, operatingProfileSchema } from './dto/heartbeat.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { DeviceAuthGuard } from '../../common/guards/device-auth.guard';
import { CurrentDevice } from '../../common/decorators/current-device.decorator';
import { setDeviceTokenCookie } from '../../common/security/device-cookie';

/**
 * Deliberately a separate controller from DevicesController (PlatformAuthGuard
 * at the class level) — a device authenticates as itself here, never as a
 * Super Admin, and can only ever update its OWN row (there is no :id param;
 * the device is identified entirely by the credential DeviceAuthGuard verified).
 */
@DeviceSyncThrottle()
@Controller('api/v1/devices/me')
@UseGuards(DeviceAuthGuard)
export class DeviceHeartbeatController {
  constructor(
    private readonly devices: DevicesService,
    private readonly config: ConfigService
  ) {}

  /**
   * POS audit Phase 1 #3: a device activated before this fix shipped has its
   * real credential only in the Authorization header the client already
   * sends on every request (DeviceAuthGuard already verified it to reach
   * this handler at all) -- this sets the same value as the new httpOnly
   * cookie, one time, so the updated client can stop persisting it to
   * localStorage without losing authentication on its next reload. Idempotent
   * and safe to call repeatedly; a device with no legacy token to migrate
   * simply never calls it.
   */
  @Post('migrate-token-cookie')
  migrateTokenCookie(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentDevice() device: Device) {
    // Deliberately header-only (not a cookie candidate): the whole point of this call is "I have
    // a legacy bearer value, turn it into a cookie" -- a caller that already only has the cookie
    // has nothing to migrate.
    const header = req.headers.authorization;
    const token = header && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    if (!token) throw new UnauthorizedException('Missing bearer token');
    setDeviceTokenCookie(res, this.config, token, device.type);
    return { ok: true };
  }

  /**
   * POS audit Phase 1 #3: a handful of client-side uses of the device token need the actual
   * string (deriving a LAN command-signature key, and the realtime channel's identity) --
   * not just "is this request authenticated." A reload that cleared the in-memory copy but
   * still carries the httpOnly cookie recovers it here, authenticated by that same cookie
   * DeviceAuthGuard already verified to reach this handler -- specifically the one candidate
   * (of possibly several device-type cookies in this browser's jar) that DeviceAuthGuard found
   * actually resolved to this device, which it attaches to the request for exactly this use.
   */
  @Get('token')
  getToken(@Req() req: Request & { deviceToken?: string }): { deviceToken: string } {
    const token = req.deviceToken;
    if (!token) throw new UnauthorizedException('Missing device credential');
    return { deviceToken: token };
  }

  @Patch('heartbeat')
  @UsePipes(new ZodValidationPipe(heartbeatSchema))
  heartbeat(@Body() body: ReturnType<typeof heartbeatSchema.parse>, @CurrentDevice() device: Device, @Req() req: { ip?: string }) {
    // The address the server actually saw, not one the terminal claims.
    return this.devices.reportHeartbeat(device, { ...body, ipAddress: req.ip?.replace(/^::ffff:/, '') });
  }

  /**
   * The self-order kiosks this restaurant has really activated, with their health, for Kiosk Admin's terminal
   * list (BUG-132). It used to know only kiosks that happened to share its browser or LAN, so a real, online
   * kiosk showed as "No Kiosk Terminals Yet".
   */
  /** Restaurant Admin assigns the kitchen station of a KDS screen. Body: { station: "Bar" } or { station: null } to clear. */
  @Put('fleet/:targetId/station')
  setStation(@Param('targetId') targetId: string, @Body() body: { station?: string | null }, @CurrentDevice() device: Device) {
    const station = typeof body?.station === 'string' ? body.station.trim().slice(0, 40) || null : null;
    return this.devices.setKitchenStation(device, targetId, station);
  }

  @Get('kiosks')
  kiosks(@CurrentDevice() device: Device) {
    return this.devices.listKiosksForRestaurant(device.restaurantId, device.branchId);
  }

  /** The device roster a Branch Core caches so it can authorize devices while offline. Console devices only. */
  @Get('roster')
  roster(@CurrentDevice() device: Device) {
    return this.devices.getBranchRoster(device);
  }

  /** A Branch Core reporting the state of the devices it serves, so the cloud fleet view stays accurate. */
  @Post('branch-report')
  branchReport(@Body() body: { devices?: unknown }, @CurrentDevice() device: Device) {
    const list = Array.isArray(body?.devices) ? (body.devices as never[]) : [];
    return this.devices.reportBranchDevices(device, list);
  }

  /** B2-054: the restaurant's current identity (name/GSTIN/FSSAI/address), for every activated terminal to pull. */
  @Get('restaurant')
  getRestaurant(@CurrentDevice() device: Device) {
    return this.devices.getRestaurantIdentity(device.restaurantId, device.branchId);
  }

  @Get('guest-request/:id')
  guestRequest(@Param('id') id: string, @CurrentDevice() device: Device) { return this.devices.guestRequestProgress(device, id); }

  @Patch('branch-operating-profile')
  @UsePipes(new ZodValidationPipe(operatingProfileSchema))
  updateBranchProfile(@Body() body: ReturnType<typeof operatingProfileSchema.parse>, @CurrentDevice() device: Device) {
    return this.devices.updateBranchOperatingProfile(device, body);
  }

  /** B2-054: Restaurant Admin's Settings save writing the restaurant's own identity back to the cloud. */
  @Patch('restaurant')
  @UsePipes(new ZodValidationPipe(restaurantIdentitySchema))
  updateRestaurant(@Body() body: ReturnType<typeof restaurantIdentitySchema.parse>, @CurrentDevice() device: Device) {
    return this.devices.updateRestaurantIdentity(device.restaurantId, body, (device as Device & {adminActorId?:string}).adminActorId);
  }
}
