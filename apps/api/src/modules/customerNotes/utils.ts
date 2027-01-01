import { CUSTOMER_NOTES_CURSOR_MAX } from '@repo/contracts';
import { z } from 'zod';

const cursorSchema = z.strictObject({
  workspaceId: z.uuid(),
  customerId: z.uuid(),
  id: z.uuid(),
  createdAt: z.iso.datetime({ precision: 3 }),
});
type Cursor = z.infer<typeof cursorSchema>;

/** Position only, no note text or author information; never treated as authentication. */
export function encodeCustomerNotesCursor(input: Cursor): string {
  return Buffer.from(JSON.stringify(cursorSchema.parse(input)), 'utf8').toString('base64url');
}

export function decodeCustomerNotesCursor(
  token: string,
  scope: { workspaceId: string; customerId: string }
): Cursor | null {
  if (token.length > CUSTOMER_NOTES_CURSOR_MAX || !/^[A-Za-z0-9_-]+$/u.test(token)) return null;
  try {
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.toString('base64url') !== token) return null;
    const value = cursorSchema.parse(JSON.parse(bytes.toString('utf8')));
    if (
      value.workspaceId.toLowerCase() !== scope.workspaceId.toLowerCase() ||
      value.customerId.toLowerCase() !== scope.customerId.toLowerCase() ||
      new Date(value.createdAt).toISOString() !== value.createdAt ||
      encodeCustomerNotesCursor(value) !== token
    )
      return null;
    return value;
  } catch {
    return null;
  }
}
