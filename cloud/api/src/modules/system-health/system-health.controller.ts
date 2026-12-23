import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { SystemHealthService } from './system-health.service';

/** Safe sign-in-screen liveness probe. Database and device details remain behind platform auth. */
@Controller('api/v1/health')
export class PublicHealthController {
  @Get()
  check() { return { status: 'ok' }; }
}

/**
 * Every top-level field is a fact this process can actually check right now. `checks` adds
 * payments/sync/scheduled-jobs/disk-space, each with a status an operator can act on --
 * see SystemHealthService for what each one actually measures and why.
 */
@Controller('api/v1/platform/system-health')
@UseGuards(PlatformAuthGuard)
export class SystemHealthController {
  constructor(private readonly health: SystemHealthService) {}

  @Get()
  check() {
    return this.health.check();
  }

  /** Runs the same checks as GET, but also opens/updates/resolves the matching incident for
   *  each one -- for an operator who wants to force a check right now instead of waiting for
   *  the next scheduled run. */
  @Post('run-checks')
  runChecks() {
    return this.health.runChecksAndOpenIncidents();
  }
}
