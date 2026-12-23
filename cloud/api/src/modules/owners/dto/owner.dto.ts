import { z } from 'zod';
import { strongPassword } from '../../../common/validation/password';

export const updateOwnerSchema = z.object({
  fullName: z.string().trim().min(2).optional(),
  phone: z.string().trim().optional()
});
export type UpdateOwnerDto = z.infer<typeof updateOwnerSchema>;

// security-audit HIGH owners-reset-password-01: this is the one path into an owner's login
// password that didn't require the same strongPassword policy every other path already does
// (setInitialPasswordSchema, activateOwnerSchema, tenantChangePasswordSchema -- see login.dto.ts's
// own B2-048 comment).
export const resetOwnerPasswordSchema = z.object({
  password: strongPassword,
  // security-audit high: this used to take no reason at all, so a password reset was
  // indistinguishable in the audit log from routine support with no explanation.
  reason: z.string().trim().min(5, 'A reason (at least 5 characters) is required').max(500)
});
export type ResetOwnerPasswordDto = z.infer<typeof resetOwnerPasswordSchema>;
