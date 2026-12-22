import { z } from 'zod';

export const deleteRestaurantSchema = z.object({
  reason: z.string().trim().max(500).optional()
});
export type DeleteRestaurantDto = z.infer<typeof deleteRestaurantSchema>;
