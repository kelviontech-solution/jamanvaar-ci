import { z } from 'zod';

// Code-quality review finding: this was a bare TypeScript interface with no runtime validation
// at all -- the only create/mutate endpoint in the platform module set with that gap. A negative
// durationDays produced an expiresAt in the past; an absurd one produced a sandbox "expiring" in
// the year 9999; sourceRestaurantId was never checked as a UUID before the Prisma lookup.
export const createSandboxSchema = z.object({
  sourceRestaurantId: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  durationDays: z.number().int().min(1).max(90).optional()
});
export type CreateSandboxDto = z.infer<typeof createSandboxSchema>;
