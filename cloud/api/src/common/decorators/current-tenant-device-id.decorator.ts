import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

/** Only valid on a route guarded by TenantAuthGuard, which attaches `tenantDeviceId` from the access token's `did` claim. */
export const CurrentTenantDeviceId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<Request & { tenantDeviceId?: string }>();
    return request.tenantDeviceId;
  }
);
