import { BadRequestException, Body, Controller, Get, Param, Post, Query, UseGuards, UsePipes } from '@nestjs/common';
import { Device, PlatformUser } from '@prisma/client';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';
import { CurrentDevice } from '../../common/decorators/current-device.decorator';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { DeviceAuthGuard } from '../../common/guards/device-auth.guard';
import { DeviceSyncThrottle } from '../../common/throttle';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { SyncObservabilityService } from './sync-observability.service';
import { recordSyncLogSchema } from './dto/record-sync-log.dto';
import { SyncReconciliationService } from './sync-reconciliation.service';

@Controller('api/v1/platform/telemetry')
export class SyncObservabilityController {
  constructor(
    private readonly syncObservabilityService: SyncObservabilityService,
    private readonly reconciliation: SyncReconciliationService
  ) {}

  @Get('database')
  @UseGuards(PlatformAuthGuard)
  getDatabaseTelemetry() {
    return this.syncObservabilityService.getPlatformTelemetry();
  }

  @Get('sync-metrics')
  @UseGuards(PlatformAuthGuard)
  getSyncMetrics() {
    return this.syncObservabilityService.getSyncMetrics();
  }

  @Get('sync-logs')
  @UseGuards(PlatformAuthGuard)
  listSyncLogs(
    @Query('restaurantId') restaurantId?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string
  ) {
    return this.syncObservabilityService.listSyncLogs({
      restaurantId,
      status,
      limit: limit ? parseInt(limit, 10) : undefined
    });
  }

  @Get('reconciliation')
  @UseGuards(PlatformAuthGuard)
  reconcile(@Query('restaurantId') restaurantId: string) {
    if (!restaurantId) throw new BadRequestException('restaurantId is required');
    return this.reconciliation.runAsPlatform(restaurantId);
  }

  @Get('trace/:traceId')
  @UseGuards(PlatformAuthGuard)
  trace(@Param('traceId') traceId: string) {
    return this.reconciliation.trace(traceId);
  }

  @Get('conflicts')
  @UseGuards(PlatformAuthGuard)
  listConflicts(@Query('restaurantId') restaurantId?: string) {
    return this.syncObservabilityService.listConflicts(restaurantId);
  }

  @Post('conflicts/:id/resolve')
  @UseGuards(PlatformAuthGuard)
  resolveConflict(
    @Param('id') conflictId: string,
    @Body('strategy') strategy: string,
    @Body('mergedVersion') mergedVersion: Record<string, unknown> | undefined,
    @CurrentPlatformUser() actor: PlatformUser
  ) {
    if (typeof strategy !== 'string' || !strategy) throw new BadRequestException('strategy is required');
    return this.syncObservabilityService.resolveConflict(conflictId, strategy, actor, mergedVersion);
  }

  // Terminal / Device Sync reporting endpoint.
  // security-audit MED-14: this had no guard at all — any anonymous caller could write
  // unbounded, fabricated telemetry rows tagged with an arbitrary restaurantId. Now
  // requires a real device credential, and restaurantId/deviceId come from that device.
  @Post('events')
  @DeviceSyncThrottle()
  @UseGuards(DeviceAuthGuard)
  @UsePipes(new ZodValidationPipe(recordSyncLogSchema))
  recordEvent(@Body() dto: ReturnType<typeof recordSyncLogSchema.parse>, @CurrentDevice() device: Device) {
    return this.syncObservabilityService.recordSyncLog(device, dto);
  }
}
