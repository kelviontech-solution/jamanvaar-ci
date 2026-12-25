import { Body, Controller, Post, UseGuards, UsePipes } from '@nestjs/common';
import { Device } from '@prisma/client';
import { z } from 'zod';
import { DeviceSyncThrottle } from '../../common/throttle';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { DeviceAuthGuard } from '../../common/guards/device-auth.guard';
import { CurrentDevice } from '../../common/decorators/current-device.decorator';
import { StaffApprovalService } from './staff-approval.service';

const verifySchema = z.object({ pin: z.string().regex(/^\d{4,8}$/) }).strict();
const renewSchema = z.object({ sessionToken: z.string().min(1).max(1200) }).strict();
// POS audit follow-up #6: purely descriptive -- carries no authorization weight of its own (the
// PIN + role check below is what actually approves this), only enriches MANAGER_PIN_APPROVED's
// audit entry with WHAT was approved, for an override that isn't a REFUND (which already carries
// its own signed, idempotency-checked `scope`). A terminal cannot use this to approve anything a
// genuine manager PIN wouldn't already have approved on its own.
const auditContextSchema = z.object({
  kind: z.literal('HIGH_DISCOUNT'),
  orderIdentifier: z.string().max(128).optional(),
  discountPercent: z.number().positive().max(100).optional(),
  discountAmountPaise: z.number().int().positive().optional(),
  reason: z.string().max(200).optional()
}).strict().optional();
const approvalSchema = verifySchema.extend({
  scope: z.object({ action: z.literal('REFUND'), paymentId: z.string().uuid(), amountPaise: z.number().int().positive(), idempotencyKey: z.string().min(8).max(128) }).strict().optional(),
  auditContext: auditContextSchema
});
const reportFailedSchema = z.object({ context: z.enum(['STAFF_LOGIN', 'MANAGER_OVERRIDE']) }).strict();

@DeviceSyncThrottle()
@Controller('api/v1/staff')
@UseGuards(DeviceAuthGuard)
export class StaffApprovalController {
  constructor(private readonly approval: StaffApprovalService) {}

  /** Is this a manager PIN? Lets a terminal that holds no PIN hashes (the public kiosk) ask the server. */
  @Post('verify-manager-pin')
  @UsePipes(new ZodValidationPipe(approvalSchema))
  verify(@Body() body: z.infer<typeof approvalSchema>, @CurrentDevice() device: Device) {
    return this.approval.verifyManagerPin(device, body.pin, body.scope, body.auditContext);
  }

  /** A staff member signs in on this terminal (POS, Captain, KDS). Returns the signed session the terminal stamps onto what it does. */
  @Post('sign-in')
  @UsePipes(new ZodValidationPipe(verifySchema))
  signIn(@Body() body: z.infer<typeof verifySchema>, @CurrentDevice() device: Device) {
    return this.approval.signIn(device, body.pin);
  }

  /** Swaps a still-valid staff session for a fresh one while the terminal is in use, so a long shift never loses it. */
  @Post('session/renew')
  @UsePipes(new ZodValidationPipe(renewSchema))
  renew(@Body() body: z.infer<typeof renewSchema>, @CurrentDevice() device: Device) {
    return this.approval.renewSession(device, body.sessionToken);
  }

  /**
   * A PIN the terminal checked against its own locally-synced copy was wrong (POS audit follow-up
   * #1/#3) -- never carries the guessed PIN, just counts the failure against the same lockout
   * `verify-manager-pin`/`sign-in` already enforce, so a human at the counter and a script calling
   * the API directly are judged by the same rule.
   */
  @Post('pin-attempt-failed')
  @UsePipes(new ZodValidationPipe(reportFailedSchema))
  reportFailed(@Body() body: z.infer<typeof reportFailedSchema>, @CurrentDevice() device: Device) {
    return this.approval.reportFailedAttempt(device, body.context);
  }
}
