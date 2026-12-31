import { z } from 'zod';

import { decodeCursor } from '../cursor';

import type { ChannelRosterKey } from './types';

const channelRosterKeySchema = z.strictObject({ t: z.iso.datetime(), id: z.uuid() });

/** Reads a roster cursor this route issued; anything forged, malformed or of another shape is null. */
export function parseChannelRosterCursor(token: string): ChannelRosterKey | null {
  const parsed = channelRosterKeySchema.safeParse(decodeCursor(token));
  return parsed.success ? parsed.data : null;
}
