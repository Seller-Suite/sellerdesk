import { z } from 'zod';

export const NOVU_TRIGGER_URL = 'https://api.novu.co/v1/events/trigger';
export const NOVU_TIMEOUT_MS = 5000;

export const RESULT_SCHEMA = z.object({
  data: z.object({ acknowledged: z.literal(true), status: z.literal('processed') }),
});
