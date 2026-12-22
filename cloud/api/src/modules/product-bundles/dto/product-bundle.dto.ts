import { z } from 'zod';

export const createProductBundleSchema = z.object({
  name: z.string().trim().min(2, 'Name is required'),
  description: z.string().trim().optional(),
  moduleCodes: z.array(z.string().trim().min(1)).min(2, 'A combo needs at least two modules'),
  priceMonthly: z.number().int().nonnegative('Monthly price must be 0 or more'),
  priceYearly: z.number().int().nonnegative().optional(),
  highlight: z.boolean().default(false),
  sortOrder: z.number().int().default(0)
});
export type CreateProductBundleDto = z.infer<typeof createProductBundleSchema>;

export const updateProductBundleSchema = createProductBundleSchema.partial();
export type UpdateProductBundleDto = z.infer<typeof updateProductBundleSchema>;
