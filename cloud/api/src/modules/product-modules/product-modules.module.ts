import { Module } from '@nestjs/common';
import { ProductModulesController } from './product-modules.controller';
import { ProductModulesService } from './product-modules.service';
import { AuditModule } from '../audit/audit.module';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';
import { ApplicationEntitlementsModule } from '../application-entitlements/application-entitlements.module';

@Module({
  imports: [AuditModule, PlatformAuthModule, ApplicationEntitlementsModule],
  controllers: [ProductModulesController],
  providers: [ProductModulesService],
  exports: [ProductModulesService]
})
export class ProductModulesModule {}
