import { Module } from '@nestjs/common';
import { BackupsService } from './backups.service';
import { BackupStorageService } from './backup-storage.service';
import { AuditModule } from '../audit/audit.module';
@Module({
  imports: [AuditModule],
  providers: [BackupsService, BackupStorageService],
  exports: [BackupsService]
})
export class BackupCoreModule {}
