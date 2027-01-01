import type { CustomerNotesPage } from '@repo/contracts';

/** All values come from the real root-owned current session and customer selection; never a default-true native gate. */
export type CustomerNotesScope = Readonly<{
  workspaceId: string;
  customerId: string;
  memberId: string;
  userId: string;
  sessionId: string;
}>;

export type CustomerNotesReader = (
  scope: CustomerNotesScope,
  control: { cursor?: string; signal: AbortSignal; isCurrent: () => boolean }
) => Promise<CustomerNotesPage>;

/**
 * The composition root owns the sticky refusal/connection authority and its lifetime.
 * readStatus returns ready only for coherent online session/member/customer permission evidence.
 * refuse latches the original authenticated visit even for a late denial from its retired customer.
 */
export type CustomerNotesAccess = {
  readStatus: () => 'ready' | 'denied' | 'unavailable';
  subscribe: (listener: () => void) => () => void;
  isCurrent: () => boolean;
  refuse: () => void;
};

export type CustomerNotesOpening = Readonly<{
  scope: CustomerNotesScope;
  /** Stable, unique identity created by the host for each opening (never reused for A -> B -> A). */
  openingId: string;
  access: CustomerNotesAccess;
  read: CustomerNotesReader;
}>;

export type CustomerNotesViewState =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'denied' }
  | { kind: 'unavailable' }
  | { kind: 'page'; page: CustomerNotesPage; cursor?: string };
