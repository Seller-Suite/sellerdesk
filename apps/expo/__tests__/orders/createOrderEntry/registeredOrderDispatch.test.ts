import {
  canonicalizeCreateOrderInput,
  operationRecoveryFingerprintPreimage,
  type CreateManualOrderInput,
  type OperationRecoveryToken,
} from '@repo/contracts';

import type { RecoveryRecord } from '@/operationRecovery/storage';
import {
  createManualOrderRecoveryStore,
  createRegisteredOrderDispatch,
  manualOrderRequestPreimage,
} from '@/orders/createOrderEntry/registeredOrderDispatch';

const { createHash, webcrypto } = jest.requireActual<{
  createHash: (algorithm: string) => {
    update: (data: string) => { digest: (encoding: 'hex') => string };
  };
  webcrypto: Crypto;
}>('node:crypto');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const INPUT: CreateManualOrderInput = {
  customerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  lines: [{ variantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', quantity: 1, discountMinor: 0 }],
  shippingMinor: 0,
  fulfilmentMethod: 'pickup',
};

function fixture() {
  let record: RecoveryRecord | null = null;
  let generation = 1;
  let revision = 0;
  let verdict: 'pending' | 'committed' | 'definitive_not_committed' = 'pending';
  let forged = false;
  let reserveAmbiguous = false;
  let allowed = true;
  const snapshot = () => record;
  const receipt = (token: OperationRecoveryToken, status = verdict) => ({
    ...token,
    kind: 'manual_order_create',
    workspaceId: forged ? INPUT.customerId : WORKSPACE,
    memberId: MEMBER,
    status,
  });
  const read = jest.fn(async (_scope, token: OperationRecoveryToken) => receipt(token));
  const store = createManualOrderRecoveryStore(
    {
      read: async () => record,
      reserveIfEmpty: async (raw, isCurrent) => {
        if (record || !isCurrent()) return false;
        record = { raw, revision: String(++revision) };
        if (reserveAmbiguous) throw new Error('lost persistence acknowledgement');
        return true;
      },
      clearIfSame: async (previous, isCurrent) => {
        if (record !== previous || !isCurrent()) return false;
        record = null;
        return true;
      },
    },
    read
  );
  const prepare = jest.fn(async ({ token }: { token: OperationRecoveryToken }) => {
    expect(record?.raw).toBe(JSON.stringify(token));
    return receipt(token, 'pending');
  });
  const dispatch = jest.fn(
    async (_call: { token: OperationRecoveryToken; isCurrent: () => boolean }) => ({}) as unknown
  );
  const fence = jest.fn(async ({ token }: { token: OperationRecoveryToken }) => {
    verdict = 'definitive_not_committed';
    return receipt(token);
  });
  const open = (explicitAdmission = true) => {
    const start = generation;
    return createRegisteredOrderDispatch({
      ...(explicitAdmission ? { isRegisteredDispatchCurrent: () => allowed } : {}),
      opening: {
        userId: 'user',
        sessionId: 'session',
        workspaceId: WORKSPACE,
        memberId: MEMBER,
        kind: 'manual_order_create',
        isCurrent: () => start === generation,
      },
      store,
      port: { prepare, dispatch, fence },
      crypto: webcrypto,
    });
  };
  return {
    open,
    snapshot,
    read,
    prepare,
    dispatch,
    fence,
    change: () => generation++,
    setVerdict: (value: typeof verdict) => (verdict = value),
    forge: () => (forged = true),
    retireAdmission: () => {
      allowed = false;
    },
    failReserve: () => {
      reserveAmbiguous = true;
    },
    remove: () => {
      record = null;
    },
    replace: (token: OperationRecoveryToken) => {
      record = { raw: JSON.stringify(token), revision: String(++revision) };
    },
  };
}

it('uses exact canonical hash bytes including normalized identifiers and secure salted token', async () => {
  const upper = {
    ...INPUT,
    customerId: INPUT.customerId.toUpperCase(),
    lines: INPUT.lines.map((line) => ({ ...line, variantId: line.variantId.toUpperCase() })),
  };
  expect(manualOrderRequestPreimage(WORKSPACE, MEMBER, upper)).toBe(
    JSON.stringify([WORKSPACE, MEMBER, canonicalizeCreateOrderInput(INPUT)])
  );
  const f = fixture();
  const answer = await f.open().submit(upper);
  expect(answer).toEqual({ status: 'pending' });
  const token = JSON.parse(f.snapshot()!.raw) as OperationRecoveryToken;
  const hash = createHash('sha256')
    .update(JSON.stringify([WORKSPACE, MEMBER, canonicalizeCreateOrderInput(INPUT)]))
    .digest('hex');
  expect(token.fingerprint).toBe(
    createHash('sha256')
      .update(operationRecoveryFingerprintPreimage('manual_order_create', token.operationId, hash))
      .digest('hex')
  );
  expect(Object.keys(token).sort()).toEqual(['fingerprint', 'operationId']);
});
it('never claims created or clears the token from a legacy-shaped successful response', async () => {
  const f = fixture();
  f.dispatch.mockResolvedValueOnce({ order: { id: INPUT.customerId } });
  const opening = f.open();
  expect(await opening.submit(INPUT)).toEqual({ status: 'pending' });
  expect(f.snapshot()).not.toBeNull();
  expect(await opening.submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  f.setVerdict('committed');
  expect(await opening.resolve()).toEqual({ status: 'committed' });
  expect(f.snapshot()).toBeNull();
  expect(await opening.submit(INPUT)).toEqual({ status: 'blocked' });
});
it('a refusal or thrown dispatch cannot clear: explicit fence and fresh exact receipt are required', async () => {
  const f = fixture();
  f.dispatch.mockRejectedValueOnce(new Error('TEST-ONLY refusal'));
  const first = f.open();
  expect(await first.submit(INPUT)).toEqual({ status: 'unknown' });
  expect(f.snapshot()).not.toBeNull();
  const recovered = f.open();
  expect(await recovered.inspect()).toEqual({ status: 'pending' });
  expect(await recovered.resolve()).toEqual({ status: 'pending' });
  expect(await recovered.resolve({ explicitFence: true })).toEqual({
    status: 'definitive_not_committed',
  });
  expect(f.snapshot()).toBeNull();
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});
it('refuses actor-mismatched terminal receipt even when token and kind are exact', async () => {
  const f = fixture();
  const visit = f.open();
  await visit.submit(INPUT);
  f.setVerdict('committed');
  f.forge();
  expect(await visit.resolve()).toEqual({ status: 'blocked' });
  expect(f.snapshot()).not.toBeNull();
});
it('retirement during registration suppresses dispatch and leaves encrypted recovery intact', async () => {
  const f = fixture();
  const visit = f.open();
  f.prepare.mockImplementationOnce(async ({ token }) => {
    f.change();
    return {
      ...token,
      status: 'pending',
      kind: 'manual_order_create',
      workspaceId: WORKSPACE,
      memberId: MEMBER,
    };
  });
  expect(await visit.submit(INPUT)).toEqual({ status: 'retired' });
  expect(f.snapshot()).not.toBeNull();
  expect(f.dispatch).not.toHaveBeenCalled();
});
it('same-tick connection/authority retirement disallows old callbacks and never clears successor', async () => {
  const f = fixture();
  const first = f.open();
  await first.submit(INPUT);
  f.change();
  const successor = f.open();
  f.setVerdict('committed');
  expect(await first.resolve({ explicitFence: true })).toEqual({ status: 'retired' });
  expect(f.fence).not.toHaveBeenCalled();
  expect(f.snapshot()).not.toBeNull();
  expect(await successor.resolve()).toEqual({ status: 'committed' });
  expect(f.snapshot()).toBeNull();
});

it('never clears an exact same-actor successor token after a successful dispatch of the predecessor', async () => {
  const f = fixture();
  const successorToken = {
    operationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    fingerprint: 'd'.repeat(64),
  };
  f.dispatch.mockImplementationOnce(async () => {
    f.replace(successorToken);
    f.setVerdict('committed');
    return { order: { id: INPUT.customerId } };
  });
  expect(await f.open().submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.snapshot()?.raw).toBe(JSON.stringify(successorToken));
  expect(f.read).not.toHaveBeenCalled();
});

it('refuses a replaced or missing pair before issuing status or a fence on this opening', async () => {
  const f = fixture();
  const visit = f.open();
  await visit.submit(INPUT);
  const replacement = {
    operationId: (JSON.parse(f.snapshot()!.raw) as OperationRecoveryToken).operationId,
    fingerprint: 'd'.repeat(64),
  };
  f.replace(replacement);
  expect(await visit.resolve({ explicitFence: true })).toEqual({ status: 'blocked' });
  expect(f.fence).not.toHaveBeenCalled();
  expect(f.snapshot()?.raw).toBe(JSON.stringify(replacement));
});

it('blocks dispatch when the per-action fresh proof retires during prepare', async () => {
  const f = fixture();
  let allowed = true;
  f.prepare.mockImplementationOnce(async ({ token }) => {
    allowed = false;
    return {
      ...token,
      status: 'pending',
      kind: 'manual_order_create',
      workspaceId: WORKSPACE,
      memberId: MEMBER,
    };
  });
  const visit = f.open();
  const controller = new AbortController();
  expect(
    await visit.submit(INPUT, { signal: controller.signal, isCurrent: () => allowed })
  ).toEqual({ status: 'retired' });
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.snapshot()).not.toBeNull();
});

it('retains the exact acknowledged pair when authoritative status contradicts a dispatched ack', async () => {
  const f = fixture();
  f.dispatch.mockImplementationOnce(async ({ token }) => ({
    ...token,
    ack: 'dispatched',
    kind: 'manual_order_create',
    workspaceId: WORKSPACE,
    memberId: MEMBER,
  }));
  f.setVerdict('definitive_not_committed');
  const visit = f.open();
  expect(await visit.submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.snapshot()).not.toBeNull();
  expect(await visit.resolve({ explicitFence: true })).toEqual({ status: 'blocked' });
  expect(f.fence).not.toHaveBeenCalled();
  expect(f.snapshot()).not.toBeNull();
  f.setVerdict('committed');
  expect(await visit.resolve()).toEqual({ status: 'committed' });
  expect(f.snapshot()).toBeNull();
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('does not infer not committed from a known missing same-device pair', async () => {
  const f = fixture();
  const visit = f.open();
  await visit.submit(INPUT);
  f.remove();
  expect(await visit.inspect()).toEqual({ status: 'blocked' });
  expect(await visit.resolve()).toEqual({ status: 'blocked' });
  expect(await visit.submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('pins a possibly persisted reservation failure and refuses any second operation after loss', async () => {
  const f = fixture();
  f.failReserve();
  const visit = f.open();
  expect(await visit.submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.snapshot()).not.toBeNull();
  expect(f.prepare).not.toHaveBeenCalled();
  f.remove();
  expect(await visit.inspect()).toEqual({ status: 'blocked' });
  expect(await visit.submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled();
});

it('does not reserve or prepare by default without independent registered admission', async () => {
  const f = fixture();
  expect(await f.open(false).submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.snapshot()).toBeNull();
  expect(f.prepare).not.toHaveBeenCalled();
});

it('rereads exact pair after prepare, and dispatches nothing after pair replacement', async () => {
  const f = fixture();
  f.prepare.mockImplementationOnce(async ({ token }) => {
    f.replace({ operationId: token.operationId, fingerprint: 'e'.repeat(64) });
    return {
      ...token,
      status: 'pending',
      kind: 'manual_order_create',
      workspaceId: WORKSPACE,
      memberId: MEMBER,
    };
  });
  expect(await f.open().submit(INPUT)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled();
});

it('passes imperative registered proof to a held credential and rejects retired admission', async () => {
  const f = fixture();
  let release!: () => void;
  let reached!: () => void;
  const started = new Promise<void>((r) => {
    reached = r;
  });
  const held = new Promise<void>((r) => {
    release = r;
  });
  f.dispatch.mockImplementationOnce(async (call) => {
    reached();
    await held;
    expect(call.isCurrent()).toBe(false);
    throw new Error('retired credential hold');
  });
  const request = f.open().submit(INPUT);
  await started;
  f.retireAdmission();
  release();
  expect(await request).toEqual({ status: 'unknown' });
  expect(f.snapshot()).not.toBeNull();
});
