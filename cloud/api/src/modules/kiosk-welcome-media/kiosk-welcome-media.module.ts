import { Module } from '@nestjs/common';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';
import { DeviceAuthGuard } from '../../common/guards/device-auth.guard';
import { DeviceKioskWelcomeVideoController, PlatformKioskWelcomeVideoController, PublicKioskWelcomeVideoController } from './kiosk-welcome-media.controller';
import { KioskWelcomeMediaService } from './kiosk-welcome-media.service';

@Module({
  imports: [PlatformAuthModule],
  controllers: [DeviceKioskWelcomeVideoController, PublicKioskWelcomeVideoController, PlatformKioskWelcomeVideoController],
  providers: [KioskWelcomeMediaService, DeviceAuthGuard]
})
export class KioskWelcomeMediaModule {}
