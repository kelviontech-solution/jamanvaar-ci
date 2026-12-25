import { Controller, Param, Post, UseGuards } from '@nestjs/common';
import { PlatformUser } from '@prisma/client';
import { LicensingService } from './licensing.service';
import { PlatformAuthGuard } from '../../common/guards/platform-auth.guard';
import { CurrentPlatformUser } from '../../common/decorators/current-platform-user.decorator';

/**
 * Super-Admin-issued offline license certificates (ENT-001 fix). Lets an operator
 * generate a signed, portable credential for a restaurant that has no live cloud
 * connection — the restaurant's local app verifies it cryptographically instead
 * of trusting a plaintext tier string.
 */
@Controller('api/v1/restaurants/:id/license-certificate')
@UseGuards(PlatformAuthGuard)
export class LicensingController {
  constructor(private readonly licensing: LicensingService) {}

  // Code-quality review finding: this was a @Get() that mints a fresh signed certificate and
  // writes an AuditLog row on every call -- a side effect on a GET that a caching proxy, a
  // browser prefetch, or an accidental double-open could trigger silently. Every other mutating
  // action in this codebase is POST/PATCH; this is the one exception.
  @Post()
  issue(@Param('id') restaurantId: string, @CurrentPlatformUser() actor: PlatformUser) {
    return this.licensing.issueCertificate(restaurantId, actor);
  }
}
