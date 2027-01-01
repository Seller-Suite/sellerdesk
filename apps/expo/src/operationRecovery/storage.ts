import {
  isTerminalOperationRecoveryStatus,
  operationRecoveryResponseSchema,
  operationRecoveryTokenSchema,
  type OperationRecoveryKind,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
} from '@repo/contracts';

/** The backend may keep a revision in memory, but persists only the protected token. */
export type RecoveryRecord = Readonly<{ raw: string; revision: string }>;
export type RecoveryStorageBackend = Readonly<{
  read: () => Promise<RecoveryRecord | null>;
  reserveIfEmpty: (raw: string, isCurrent: () => boolean) => Promise<boolean>;
  clearIfSame: (record: RecoveryRecord, isCurrent: () => boolean) => Promise<boolean>;
}>;

/** Captured by the real root/selection/member owner. Nothing in this opening is persisted. */
export type RecoveryOpening = Readonly<{
  userId: string;
  sessionId: string;
  workspaceId: string;
  memberId: string;
  kind?: OperationRecoveryKind;
  isCurrent: () => boolean;
}>;

export type RecoveryReceiptReader = (
  opening: RecoveryOpening,
  token: OperationRecoveryToken
) => Promise<unknown>;

export class RecoveryStorageUnavailable extends Error {
  constructor() {
    super('Operation recovery storage is unavailable.');
    this.name = 'RecoveryStorageUnavailable';
  }
}

type Blocked = { status: 'blocked' };
const blocked = (): Blocked => ({ status: 'blocked' });

function current(opening: RecoveryOpening) {
  try {
    return Boolean(
      opening.userId &&
      opening.sessionId &&
      opening.workspaceId &&
      opening.memberId &&
      opening.isCurrent()
    );
  } catch {
    return false;
  }
}
function sameToken(a: OperationRecoveryToken, b: OperationRecoveryToken) {
  return a.operationId === b.operationId && a.fingerprint === b.fingerprint;
}

/** Defense in depth: even direct platform callers cannot persist arbitrary JSON or business data. */
export function normalizeRecoveryRaw(raw: string): string {
  try {
    return JSON.stringify(operationRecoveryTokenSchema.parse(JSON.parse(raw)));
  } catch {
    throw new RecoveryStorageUnavailable();
  }
}

function parseRecord(record: RecoveryRecord): OperationRecoveryToken {
  try {
    return operationRecoveryTokenSchema.parse(JSON.parse(record.raw));
  } catch {
    // Corruption is not an empty slot; never overwrite or discard it.
    throw new RecoveryStorageUnavailable();
  }
}

function terminalMatches(
  receipt: OperationRecoveryResponse,
  token: OperationRecoveryToken,
  opening: RecoveryOpening
) {
  return (
    receipt.status !== 'unknown' &&
    isTerminalOperationRecoveryStatus(receipt.status) &&
    sameToken(receipt, token) &&
    receipt.workspaceId === opening.workspaceId &&
    receipt.memberId === opening.memberId &&
    (opening.kind === undefined || opening.kind === receipt.kind)
  );
}

/**
 * A conservative single device slot across all operations and accounts. Empty local storage
 * never proves absence of a server receipt; the caller still needs authoritative prepare/status.
 * Only a fresh reservation is eligible to proceed to that server boundary; an existing slot
 * requires reconciliation, even when its token matches a newly requested operation.
 */
export function createDeviceRecoveryStore(
  backend: RecoveryStorageBackend,
  readReceipt: RecoveryReceiptReader
) {
  return Object.freeze({
    async readPending(
      opening: RecoveryOpening
    ): Promise<
      Blocked | { status: 'empty' } | { status: 'pending'; token: OperationRecoveryToken }
    > {
      if (!current(opening)) return blocked();
      try {
        const record = await backend.read();
        if (!current(opening)) return blocked();
        return record ? { status: 'pending', token: parseRecord(record) } : { status: 'empty' };
      } catch {
        return blocked();
      }
    },

    async reserve(
      opening: RecoveryOpening,
      input: OperationRecoveryToken
    ): Promise<Blocked | { status: 'reserved' } | { status: 'occupied' }> {
      if (!current(opening) || opening.kind === undefined) return blocked();
      try {
        const token = operationRecoveryTokenSchema.parse(input);
        const reserved = await backend.reserveIfEmpty(JSON.stringify(token), () =>
          current(opening)
        );
        // If retirement happened while the OS write was in flight, leave the slot intact.
        if (!current(opening)) return blocked();
        return reserved ? { status: 'reserved' } : { status: 'occupied' };
      } catch {
        return blocked();
      }
    },

    async reconcileAndClear(
      opening: RecoveryOpening,
      expectedToken?: OperationRecoveryToken
    ): Promise<
      | Blocked
      | { status: 'empty' }
      | { status: 'pending' | 'unknown' }
      | {
          status: 'resolved';
          outcome: 'committed' | 'definitive_not_committed';
          kind: OperationRecoveryKind;
        }
    > {
      if (!current(opening)) return blocked();
      try {
        const expected =
          expectedToken === undefined
            ? undefined
            : operationRecoveryTokenSchema.parse(expectedToken);
        const record = await backend.read();
        if (!current(opening)) return blocked();
        if (!record) return expected ? blocked() : { status: 'empty' };
        const token = parseRecord(record);
        // A caller acting on a previous slot must never query or clear its successor, even
        // if that successor belongs to the same actor and has already committed.
        if (expected && !sameToken(token, expected)) return blocked();
        const receipt = operationRecoveryResponseSchema.parse(await readReceipt(opening, token));
        if (!current(opening) || !sameToken(receipt, token)) return blocked();
        if (receipt.status === 'unknown') return { status: 'unknown' };
        if (
          receipt.workspaceId !== opening.workspaceId ||
          receipt.memberId !== opening.memberId ||
          (opening.kind !== undefined && receipt.kind !== opening.kind)
        )
          return blocked();
        if (receipt.status === 'pending') return { status: 'pending' };
        if (!terminalMatches(receipt, token, opening)) return blocked();
        const cleared = await backend.clearIfSame(record, () => current(opening));
        if (!cleared || !current(opening)) return blocked();
        return { status: 'resolved', outcome: receipt.status, kind: receipt.kind };
      } catch {
        return blocked();
      }
    },
  });
}
