import {
  createManualOrderInputSchema,
  fulfilmentMethodSchema,
  fulfilmentMethodNeedsAddress,
  minorUnitsSchema,
  orderCurrencySchema,
} from '@repo/contracts';
import { buildPermissionsKey } from '../utils';
import type { DraftScope, ManualOrderDraft, DraftComposition } from './types';

// Capture identity when editing begins. No notes or address are stored here.
export function captureDraftOwner(scope: DraftScope): Readonly<DraftScope> {
  const { userId, workspaceId, permissions, sessionId, openId, selectionId, customerId, currency } =
    scope;
  return Object.freeze({
    userId,
    workspaceId,
    permissions: Object.freeze([...permissions]),
    sessionId,
    openId,
    selectionId,
    customerId,
    currency,
  });
}

// Require an authorised opening and the same saved selection before reading private fields.
function matchesScope(current: DraftScope, owner: Readonly<DraftScope>) {
  return (
    current.permissions.includes('orders.create') &&
    owner.permissions.includes('orders.create') &&
    buildPermissionsKey(current.permissions) === buildPermissionsKey(owner.permissions) &&
    current.customerId === owner.customerId &&
    current.currency === owner.currency &&
    (['userId', 'workspaceId', 'sessionId', 'openId', 'selectionId'] as const).every(
      (key) => current[key]?.trim() && current[key] === owner[key]
    )
  );
}

// Exclude UUID sentinels that cannot represent a saved customer or catalog selection.
function isPlaceholder(id: string) {
  return (
    id === '00000000-0000-0000-0000-000000000000' ||
    id.toLowerCase() === 'ffffffff-ffff-ffff-ffff-ffffffffffff'
  );
}

// Compose a detached input without retaining draft data or exposing field values on failure.
export function composeManualOrder(
  current: DraftScope | null,
  draft: ManualOrderDraft
): DraftComposition {
  if (!current || !matchesScope(current, draft.owner)) return { ok: false, field: 'scope' };
  if (!current.customerId || isPlaceholder(current.customerId))
    return { ok: false, field: 'customerId' };
  const currency = orderCurrencySchema.safeParse(current.currency);
  if (!currency.success) return { ok: false, field: 'currency' };
  const method = fulfilmentMethodSchema.safeParse(draft.fulfilmentMethod);
  if (!method.success) return { ok: false, field: 'fulfilmentMethod' };
  const shipping = minorUnitsSchema.safeParse(draft.shippingMinor);
  if (!shipping.success) return { ok: false, field: 'shippingMinor' };
  const notes = draft.notes?.trim();
  const parsed = createManualOrderInputSchema.safeParse({
    customerId: current.customerId,
    currency: currency.data,
    lines: draft.lines,
    fulfilmentMethod: method.data,
    shippingMinor: shipping.data,
    ...(fulfilmentMethodNeedsAddress(method.data)
      ? { shippingAddress: draft.shippingAddress }
      : {}),
    ...(notes ? { notes } : {}),
  });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === 'customerId' || field === 'shippingAddress' || field === 'notes')
      return { ok: false, field };
    return { ok: false, field: 'lines' };
  }
  if (parsed.data.lines.some((line) => isPlaceholder(line.variantId)))
    return { ok: false, field: 'lines' };
  return { ok: true, input: parsed.data };
}
