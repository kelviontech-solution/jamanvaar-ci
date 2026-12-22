import { Module } from '@nestjs/common';
import { ProductBundlesController } from './product-bundles.controller';
import { ProductBundlesService } from './product-bundles.service';
import { AuditModule } from '../audit/audit.module';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';

@Module({
  imports: [AuditModule, PlatformAuthModule],
  controllers: [ProductBundlesController],
  providers: [ProductBundlesService],
  exports: [ProductBundlesService]
})
export class ProductBundlesModule {}
