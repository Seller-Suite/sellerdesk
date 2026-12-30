import type { AddressSnapshot, CreateManualOrderInput, FulfilmentMethod } from '@repo/contracts';
import type { OrderWorkspaceScope } from '../types';

// Renew openId after closing or losing access, and selectionId on every customer change.
export type DraftScope = OrderWorkspaceScope & {
  sessionId: string;
  openId: string;
  selectionId: string;
  customerId: string | null;
  currency: string | null;
};

export type ManualOrderDraft = {
  owner: Readonly<DraftScope>;
  lines: readonly CreateManualOrderInput['lines'][number][];
  fulfilmentMethod: FulfilmentMethod | null;
  shippingMinor: number | null;
  shippingAddress?: AddressSnapshot | null;
  notes?: string;
};

export type DraftComposition =
  | { ok: true; input: CreateManualOrderInput }
  | {
      ok: false;
      field:
        | 'scope'
        | 'customerId'
        | 'currency'
        | 'lines'
        | 'fulfilmentMethod'
        | 'shippingMinor'
        | 'shippingAddress'
        | 'notes';
    };
