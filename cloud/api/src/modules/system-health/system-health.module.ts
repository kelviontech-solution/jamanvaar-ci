import { Module } from '@nestjs/common';
import { PublicHealthController, SystemHealthController } from './system-health.controller';
import { SystemHealthService } from './system-health.service';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';
import { JobsModule } from '../jobs/jobs.module';
import { IncidentsModule } from '../incidents/incidents.module';
import { SyncObservabilityModule } from '../sync-observability/sync-observability.module';

@Module({
  imports: [PlatformAuthModule, JobsModule, IncidentsModule, SyncObservabilityModule],
  controllers: [SystemHealthController, PublicHealthController],
  providers: [SystemHealthService]
})
export class SystemHealthModule {}
