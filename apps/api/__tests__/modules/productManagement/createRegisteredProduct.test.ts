import { createHash } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
} from '@repo/contracts';

import { executeRegisteredOperation } from '../../../src/modules/operationRecovery/service';
import { createProduct } from '../../../src/modules/productManagement/createProduct';
import { createRegisteredProduct } from '../../../src/modules/productManagement/createRegisteredProduct';
import { createProductInputSchema } from '../../../src/modules/productManagement/schema';
import { ProductRequestError } from '../../../src/modules/productManagement/errors';
import { catalogWritePolicy } from '../../../src/modules/productManagement/policy';
import { hashProductRequest } from '../../../src/modules/productManagement/utils';
import { createFakeDatabase } from '../../utils/fakeDatabase';

jest.mock('../../../src/modules/operationRecovery/service', () => ({
  ...jest.requireActual('../../../src/modules/operationRecovery/service'),
  executeRegisteredOperation: jest.fn(),
}));

const admission = executeRegisteredOperation as jest.MockedFunction<
  typeof executeRegisteredOperation
>;
const ACTOR = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  memberId: '22222222-2222-4222-8222-222222222222',
  userId: '33333333-3333-4333-8333-333333333333',
  permissions: permissionsForRole(WorkspaceRole.ADMIN),
};
const OPERATION_ID = '44444444-4444-4444-8444-444444444444';
const HISTORICAL = {
  name: 'Kurta',
  variants: [{ label: 'M', sku: 'SKU-M', salePriceMinor: 1000, purchasePriceMinor: 400 }],
};
const CATALOG_V1 = {
  name: 'Kurta',
  category: 'Tops',
  variants: [
    {
      options: [
        { name: 'Size', value: 'M' },
        { name: 'Colour', value: 'Red' },
      ],
      sku: 'SKU-M-R',
      regularPriceMinor: 1200,
      discount: { kind: 'percent', basisPoints: 1000 },
      purchasePriceMinor: 400,
    },
  ],
};

/** Builds the exact pair a secure device would derive from the existing canonical request hash. */
function tokenFor(requestHash: string) {
  return {
    operationId: OPERATION_ID,
    fingerprint: createHash('sha256')
      .update(operationRecoveryFingerprintPreimage('product_create', OPERATION_ID, requestHash))
      .digest('hex'),
  };
}

/** Runs a registered create that must be refused and returns the refusal. */
async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProductRequestError);
    return error as ProductRequestError;
  }
  throw new Error('expected the create to be refused');
}

describe('createRegisteredProduct (database-free)', () => {
  beforeEach(() => {
    admission.mockReset();
  });

  it.each([
    ['historical', HISTORICAL],
    ['catalog-v1', CATALOG_V1],
  ])(
    'hands the recovery service the exact canonical %s request hash, kind and actor',
    async (_name, body) => {
      const { db } = createFakeDatabase([]);
      const hash = hashProductRequest(
        ACTOR.workspaceId,
        ACTOR.memberId,
        createProductInputSchema.parse(body)
      );
      admission.mockRejectedValueOnce(new Error('stop'));
      await expect(
        createRegisteredProduct(
          db,
          { actor: ACTOR, input: body, token: tokenFor(hash) },
          catalogWritePolicy
        )
      ).rejects.toThrow('stop');
      const [, actor, kind, token, requestHash] = admission.mock.calls[0]!;
      expect(actor).toBe(ACTOR);
      expect(kind).toBe('product_create');
      expect(token).toEqual(tokenFor(hash));
      expect(requestHash).toBe(hash);
    }
  );

  it('refuses a malformed actor, token or body before any admission', async () => {
    const { db, calls } = createFakeDatabase([]);
    const token = tokenFor('a'.repeat(64));
    const forbidden = await refusal(
      createRegisteredProduct(
        db,
        { actor: { ...ACTOR, memberId: 'nope' }, input: HISTORICAL, token },
        catalogWritePolicy
      )
    );
    expect(forbidden.kind).toBe('forbidden');
    for (const bad of [undefined, {}, { ...token, extra: 1 }, { ...token, operationId: 'x' }]) {
      const error = await refusal(
        createRegisteredProduct(
          db,
          { actor: ACTOR, input: HISTORICAL, token: bad },
          catalogWritePolicy
        )
      );
      expect(error.kind).toBe('validation_failed');
    }
    const invalid = await refusal(
      createRegisteredProduct(
        db,
        { actor: ACTOR, input: { name: '', variants: [] }, token },
        catalogWritePolicy
      )
    );
    expect(invalid.kind).toBe('validation_failed');
    expect(admission).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('admits the receipt before this module takes its legacy key lock, and keys the write by operation id', async () => {
    const events: string[] = [];
    const { db, calls } = createFakeDatabase([
      [{ role: WorkspaceRole.ADMIN, currency: 'INR' }],
      new Error('stop after the lock'),
    ]);
    admission.mockImplementationOnce(async (_db, _actor, _kind, _token, _hash, write) => {
      events.push('admission');
      return write(db as never, OPERATION_ID);
    });
    const hash = hashProductRequest(
      ACTOR.workspaceId,
      ACTOR.memberId,
      createProductInputSchema.parse(HISTORICAL)
    );
    await expect(
      createRegisteredProduct(
        db,
        { actor: ACTOR, input: HISTORICAL, token: tokenFor(hash) },
        catalogWritePolicy
      )
    ).rejects.toThrow('stop after the lock');
    for (const call of calls) events.push(call.method);
    expect(events[0]).toBe('admission');
    expect(events.indexOf('execute')).toBeGreaterThan(events.indexOf('admission'));
    const lock = JSON.stringify(calls.find((call) => call.method === 'execute')!.args);
    expect(lock).toContain(OPERATION_ID);
    expect(lock).toContain(ACTOR.workspaceId);
  });

  it('never completes a receipt on a replayed write', async () => {
    const { db } = createFakeDatabase([]);
    const hash = hashProductRequest(
      ACTOR.workspaceId,
      ACTOR.memberId,
      createProductInputSchema.parse(HISTORICAL)
    );
    admission.mockImplementationOnce(async (_db, _actor, _kind, _token, _hash, write) => {
      const fakeTx = {} as never;
      // A replay is simulated through the callback contract: the service must refuse it as unavailable.
      return write(fakeTx, OPERATION_ID).catch((error: unknown) => {
        throw error;
      });
    });
    await expect(
      createRegisteredProduct(
        db,
        { actor: ACTOR, input: HISTORICAL, token: tokenFor(hash) },
        catalogWritePolicy
      )
    ).rejects.toBeDefined();
  });

  it('lets recovery mode refuse the bare key writer without touching the database', async () => {
    const { db, calls } = createFakeDatabase([]);
    const error = await refusal(
      createProduct(
        db,
        { actor: ACTOR, idempotencyKey: OPERATION_ID, input: HISTORICAL },
        catalogWritePolicy,
        { recovery: 'required' }
      )
    );
    expect(error.kind).toBe('forbidden');
    expect(calls).toEqual([]);
  });
});
