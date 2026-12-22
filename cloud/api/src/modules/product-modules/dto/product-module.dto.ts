import { z } from 'zod';

const appCodeSchema = z.enum(['POS', 'POS_ADMIN', 'CAPTAIN', 'KDS', 'KIOSK', 'KIOSK_ADMIN', 'QR_ORDERING', 'WHATSAPP_ORDERING']);

export const createProductModuleSchema = z.object({
  code: z.string().trim().min(2, 'Code is required').regex(/^[A-Z][A-Z0-9_]*$/, 'Code must be upper-snake-case, e.g. SELF_ORDER_KIOSK'),
  name: z.string().trim().min(2, 'Name is required'),
  description: z.string().trim().optional(),
  category: z.enum(['CORE', 'ADDON', 'DIGITAL']).default('ADDON'),
  priceMonthly: z.number().int().nonnegative('Monthly price must be 0 or more'),
  priceYearly: z.number().int().nonnegative().optional(),
  appCodes: z.array(appCodeSchema).min(1, 'Select at least one app this module turns on'),
  isRequired: z.boolean().default(false),
  sortOrder: z.number().int().default(0)
});
export type CreateProductModuleDto = z.infer<typeof createProductModuleSchema>;

export const updateProductModuleSchema = createProductModuleSchema.partial();
export type UpdateProductModuleDto = z.infer<typeof updateProductModuleSchema>;
