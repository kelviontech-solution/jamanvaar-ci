import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TenantAuthController, TenantMeController, PublicPlatformNoticeController } from './tenant-auth.controller';
import { TenantAuthService } from './tenant-auth.service';
import { TenantAuthGuard } from '../../common/guards/tenant-auth.guard';
import { AuditModule } from '../audit/audit.module';
import { ApplicationEntitlementsModule } from '../application-entitlements/application-entitlements.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { DevicesModule } from '../devices/devices.module';
import { FirstLoginModule } from '../first-login/first-login.module';

@Module({
  imports: [JwtModule.register({}), AuditModule, ApplicationEntitlementsModule, RestaurantsModule, DevicesModule, FirstLoginModule],
  controllers: [TenantAuthController, TenantMeController, PublicPlatformNoticeController],
  providers: [TenantAuthService, TenantAuthGuard],
  exports: [TenantAuthGuard, TenantAuthService, JwtModule]
})
export class TenantAuthModule {}
