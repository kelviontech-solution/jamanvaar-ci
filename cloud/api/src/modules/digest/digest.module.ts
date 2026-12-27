import { Module } from '@nestjs/common';
import { DigestService } from './digest.service';
import { RestaurantDigestService } from './restaurant-digest.service';
import { BackupAlertService } from './backup-alert.service';
import { DashboardModule } from '../dashboard/dashboard.module';

@Module({
  imports: [DashboardModule],
  providers: [DigestService, RestaurantDigestService, BackupAlertService],
  exports: [DigestService, RestaurantDigestService, BackupAlertService]
})
export class DigestModule {}
