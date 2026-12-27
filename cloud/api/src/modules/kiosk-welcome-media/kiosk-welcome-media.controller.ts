import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { Device } from '@prisma/client';
import { DeviceAuthGuard } from '../../common/guards/device-auth.guard';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { CurrentDevice } from '../../common/decorators/current-device.decorator';
import { KioskWelcomeMediaService } from './kiosk-welcome-media.service';

/** The pos-admin console authenticates to the cloud as its own Device (type POS_ADMIN) -- same
 *  guard /api/v1/devices/me/welcome-designs and /fleet/* already use -- so this reuses that
 *  identity rather than inventing a new auth path for one feature. */
@Controller('api/v1/devices/me/welcome-video')
@UseGuards(DeviceAuthGuard)
export class DeviceKioskWelcomeVideoController {
  constructor(private readonly media: KioskWelcomeMediaService) {}

  @Post()
  upload(@Body() body: { data: string; durationSeconds: number; width: number; height: number }, @CurrentDevice() device: Device) {
    return this.media.upload(device.restaurantId, body);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @CurrentDevice() device: Device) {
    await this.media.remove(device.restaurantId, id);
    return { deleted: true };
  }
}

/** Unauthenticated by design, exactly like /api/v1/public/qr/images/:hash and
 *  /api/v1/public/welcome-designs/:id/:variant: the hash itself is the only credential, the
 *  content is immutable once stored, and a kiosk must be able to fetch (and the browser Cache
 *  API must be able to re-fetch after an eviction) without carrying any session. */
@Controller('api/v1/public/kiosk/welcome-video')
export class PublicKioskWelcomeVideoController {
  constructor(private readonly media: KioskWelcomeMediaService) {}

  @Get(':hash')
  async stream(@Param('hash') hash: string, @Res() res: Response) {
    const video = await this.media.readByHash(hash);
    if (!video) throw new NotFoundException('Video not found');
    res
      .set({ 'Content-Type': video.contentType, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' })
      .send(video.data);
  }
}

/** Platform-wide visibility: which restaurants have a video welcome screen and how much storage
 *  each is using. Read-only -- Super Admin does not manage individual videos from here, just
 *  sees who has them (see KioskWelcomeMediaService.platformUsageReport). */
@Controller('api/v1/platform/kiosk-welcome-videos')
@UseGuards(PlatformAuthGuard)
export class PlatformKioskWelcomeVideoController {
  constructor(private readonly media: KioskWelcomeMediaService) {}

  @Get()
  report() {
    return this.media.platformUsageReport();
  }
}
