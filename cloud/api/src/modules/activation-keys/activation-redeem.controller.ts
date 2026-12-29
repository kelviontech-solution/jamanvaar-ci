import { PublicAuthThrottle } from '../../common/throttle';
import { Body, Controller, Post, Res, UsePipes } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { ActivationKeysService } from './activation-keys.service';
import { redeemActivationKeySchema } from './dto/activation-key.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { setDeviceTokenCookie } from '../../common/security/device-cookie';

/**
 * Deliberately a separate, unguarded controller from ActivationKeysController
 * (which carries a class-level @UseGuards(PlatformAuthGuard)) — a device
 * redeeming a code has no platform or tenant session at this point.
 */
@Controller('api/v1/activation')
export class ActivationRedeemController {
  constructor(
    private readonly activationKeys: ActivationKeysService,
    private readonly config: ConfigService
  ) {}

  @Post('redeem')
  @PublicAuthThrottle()
  @UsePipes(new ZodValidationPipe(redeemActivationKeySchema))
  async redeem(
    @Body() body: ReturnType<typeof redeemActivationKeySchema.parse>,
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.activationKeys.redeem(body);
    // POS audit Phase 1 #3: see device-cookie.ts. The JSON body below still
    // carries deviceToken too, unchanged, for any client build predating this.
    if ('deviceToken' in result) setDeviceTokenCookie(res, this.config, result.deviceToken, result.device.type);
    return result;
  }
}
