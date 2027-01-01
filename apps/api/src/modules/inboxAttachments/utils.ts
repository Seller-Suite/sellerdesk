import { isPrivateAttachmentHttpsUrl } from '@repo/contracts';
import { z } from 'zod';

import type { AttachmentPolicy } from './types';

const attachmentPolicySchema = z.strictObject({
  downloadUrlTtlSeconds: z.int().positive(),
  downloadUrlOrigin: z.string().refine((origin) => {
    if (!isPrivateAttachmentHttpsUrl(origin)) return false;
    try {
      return new URL(origin).origin === origin;
    } catch {
      return false;
    }
  }),
});

/**
 * Validates the approved attachment policy exactly as given. There is no default: a missing field, an unknown field or a
 * non-positive number throws, so a half-configured host fails at construction instead of serving an invented value.
 */
export function parseAttachmentPolicy(input: unknown): AttachmentPolicy {
  const parsed = attachmentPolicySchema.safeParse(input);
  if (!parsed.success) throw new Error('attachment_policy_invalid');
  return parsed.data;
}

/** Tells whether a stored object key lies inside this workspace's own key prefix; a key outside it is never signed or deleted. */
export function isWorkspaceStorageKey(key: string, workspaceId: string): boolean {
  const prefix = `${workspaceId}/`;
  return (
    key.startsWith(prefix) &&
    key.length > prefix.length &&
    !key.includes('..') &&
    !key.includes('//') &&
    !key.includes('\\')
  );
}

/** Turns a database byte count into a number a client can hold, or null when it is absent or not a safe integer. */
export function toSafeByteSize(value: bigint | null): number | null {
  if (value === null) return null;
  const size = Number(value);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}
