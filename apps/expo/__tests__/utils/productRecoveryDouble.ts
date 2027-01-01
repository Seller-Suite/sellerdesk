import { ApiError, type ApiClient } from '@repo/api-client';
import { API_ERROR_CODES, type OperationRecoveryToken } from '@repo/contracts';

import {
  createDeviceRecoveryStore,
  type RecoveryRecord,
  type RecoveryStorageBackend,
} from '@/operationRecovery/storage';
import type {
  CreateProductRecoveryPort,
  ProductRecoveryCall,
  ProductRecoveryPort,
} from '@/catalog/createProductRecovery/types';

export const RECOVERY_WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
export const RECOVERY_MEMBER_ID = '22222222-2222-4222-8222-222222222222';

export type CreateMode =
  'ok' | 'commitThenLose' | 'loseBeforeCommit' | 'skuConflict' | 'unprocessable' | 'denied';

type ReceiptState = 'pending' | 'committed' | 'definitive_not_committed';

/** An in-memory device slot with the real store's compare-and-set semantics; it survives owner restarts. */
export function createMemoryBackend(): RecoveryStorageBackend & { raw: () => string | null } {
  let record: RecoveryRecord | null = null;
  let revision = 0;
  return {
    read: async () => record,
    reserveIfEmpty: async (raw, isCurrent) => {
      if (record || !isCurrent()) return false;
      revision += 1;
      record = { raw, revision: String(revision) };
      return true;
    },
    clearIfSame: async (existing, isCurrent) => {
      if (!isCurrent() || record?.raw !== existing.raw || record.revision !== existing.revision)
        return false;
      record = null;
      return true;
    },
    raw: () => record?.raw ?? null,
  };
}

/** A synthetic server receipt table and product writer; no network, provider or customer data. */
export function createProductRecoveryDouble() {
  const receipts = new Map<string, ReceiptState>();
  const calls = { prepare: 0, create: 0, status: 0, fence: 0 };
  const created: { operationId: string; payload: string }[] = [];
  const state = {
    mode: 'ok' as CreateMode,
    prepareFails: false,
    fenceFails: false,
    statusFails: false,
    prepareEcho: undefined as undefined | ((call: ProductRecoveryCall) => unknown),
    memberOverride: undefined as undefined | string,
    gate: undefined as undefined | Promise<void>,
  };

  /** The exact public receipt shape the server's recovery routes return. */
  function receiptFor(call: ProductRecoveryCall, status: ReceiptState) {
    return {
      ...call.token,
      kind: 'product_create',
      status,
      workspaceId: call.workspaceId,
      memberId: state.memberOverride ?? call.memberId,
    };
  }

  const port: ProductRecoveryPort = {
    async prepare(call) {
      calls.prepare += 1;
      if (state.prepareFails) throw new Error('network');
      if (!receipts.has(call.token.operationId)) receipts.set(call.token.operationId, 'pending');
      return state.prepareEcho
        ? state.prepareEcho(call)
        : receiptFor(call, receipts.get(call.token.operationId)!);
    },
    async status(call) {
      calls.status += 1;
      if (state.statusFails) throw new Error('network');
      const receipt = receipts.get(call.token.operationId);
      if (!receipt) return { ...call.token, status: 'unknown' };
      return receiptFor(call, receipt);
    },
    async fence(call) {
      calls.fence += 1;
      if (state.fenceFails) throw new Error('network');
      if (receipts.get(call.token.operationId) === 'pending')
        receipts.set(call.token.operationId, 'definitive_not_committed');
      return receiptFor(call, receipts.get(call.token.operationId) ?? 'pending');
    },
    async create(call) {
      calls.create += 1;
      await state.gate;
      if (state.mode === 'denied') throw new ApiError(403, 'forbidden', 'Not allowed.');
      if (state.mode === 'skuConflict')
        throw new ApiError(409, API_ERROR_CODES.SKU_CONFLICT, 'SKU in use.');
      if (state.mode === 'unprocessable') throw new ApiError(422, 'validation_failed', 'Invalid.');
      if (state.mode === 'loseBeforeCommit') throw new Error('network');
      if (receipts.get(call.token.operationId) !== 'pending') throw new Error('unavailable');
      receipts.set(call.token.operationId, 'committed');
      created.push({ operationId: call.token.operationId, payload: call.payload });
      if (state.mode === 'commitThenLose') throw new Error('network');
      const body = JSON.parse(call.payload) as { name: string };
      return {
        replayed: false,
        product: { id: '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: body.name, currency: 'INR' },
      } as never;
    },
  };
  const createPort: CreateProductRecoveryPort = () => port;

  /** A device slot store over this double's authoritative status reader. */
  function storeOver(backend: RecoveryStorageBackend) {
    return (readReceipt: Parameters<typeof createDeviceRecoveryStore>[1]) =>
      createDeviceRecoveryStore(backend, readReceipt);
  }

  return { port, createPort, receipts, calls, created, state, storeOver };
}

export type ProductRecoveryDouble = ReturnType<typeof createProductRecoveryDouble>;
export type { ApiClient, OperationRecoveryToken };
