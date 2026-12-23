import { z } from 'zod';

export const deleteRestaurantSchema = z.object({
  // security-audit high: this used to be optional with no other safeguard, for an action that
  // blocks every terminal for this restaurant at once (login, cloud backup, order sync).
  reason: z.string().trim().min(3, 'A reason is required').max(500)
});
export type DeleteRestaurantDto = z.infer<typeof deleteRestaurantSchema>;
