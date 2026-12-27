import { z } from 'zod';

export const tableServiceSchema = z.object({ captainServesTables: z.boolean() });
