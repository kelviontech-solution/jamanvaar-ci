import { z } from 'zod';

// Code-quality review finding: this was a bare TypeScript interface with no runtime validation,
// unlike every other device-writable endpoint (order-sync's pushOrderSyncSchema, inventory-ledger's
// movementSchema, qr's placeQrOrderSchema, etc.) -- an invalid entityType/action/status string fell
// through to Prisma's enum validation and surfaced as an unhandled 500 instead of a clean 400. The
// real security gap here (no auth at all) was already fixed per security-audit MED-14; this closes
// the leftover validation gap.
export const recordSyncLogSchema = z.object({
  branchId: z.string().uuid().optional(),
  entityType: z.enum(['ORDER', 'MENU', 'INVENTORY', 'CUSTOMER']),
  action: z.enum(['CREATE', 'UPDATE', 'DELETE']),
  status: z.enum(['SUCCESS', 'FAILED', 'PENDING']),
  latencyMs: z.number().int().min(0).optional(),
  payloadSize: z.number().int().min(0).optional(),
  errorMessage: z.string().trim().max(2000).optional()
});
export type RecordSyncLogDto = z.infer<typeof recordSyncLogSchema>;
