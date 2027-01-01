import { createApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { captureManualOrderRecoveryOpening } from '@/orders/createOrderEntry/manualOrderRecoveryOpening';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createFakeConnection } from '../../utils/connectionFixture';

const WORKSPACE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PERMISSIONS = ['orders.create', 'orders.read'] as const;
const settled = {
  data: {
    user: { id: 'user', emailVerified: true },
    session: { id: 'session', userId: 'user' },
  },
  isPending: false,
  isRefetching: false,
};

function fixture() {
  let raw = settled;
  const root = createRootSessionAuthority({ get: () => raw, listen: () => () => undefined });
  const proof = root.getSnapshot();
  const client = createApiClient('https://example.invalid', {
    fetch: async () => {
      throw new Error('TEST-ONLY no transport');
    },
  });
  const selection = createWorkspaceSelectionProof();
  const authority = { userId: 'user', sessionId: 'session', client };
  selection.commit(WORKSPACE, PERMISSIONS.join(','), authority);
  const connection = createFakeConnection();
  const capability: WorkspaceWriteCapabilities = {
    workspaceId: WORKSPACE,
    memberId: MEMBER,
    permissions: [...PERMISSIONS],
    currency: 'INR',
    canCreateOrder: true,
    canCreateProduct: false,
    canAdjustStock: false,
  };
  let opening = true;
  let capCurrent = true;
  const capture = () =>
    captureManualOrderRecoveryOpening({
      root: { proof, isCurrent: (candidate) => root.getSnapshot() === candidate },
      selection: selection.proof,
      connection: connection.proof,
      client,
      capability,
      isCapabilityCurrent: (candidate) => capCurrent && candidate === capability,
      isOpeningCurrent: () => opening,
    });
  return {
    capture,
    selection,
    connection,
    rootFlap() {
      raw = { ...settled, isRefetching: true };
      root.getSnapshot();
      raw = settled;
      root.getSnapshot();
    },
    selectFlap() {
      selection.retire();
      selection.commit(WORKSPACE, PERMISSIONS.join(','), authority);
    },
    close() {
      opening = false;
    },
    retireCapability() {
      capCurrent = false;
    },
  };
}

it('captures exact root, selection, actor capability and connection', () => {
  expect(fixture().capture()).toMatchObject({
    kind: 'manual_order_create',
    workspaceId: WORKSPACE,
    memberId: MEMBER,
  });
});
it.each(['rootFlap', 'selectFlap', 'close', 'retireCapability'] as const)(
  'retains no authority after %s',
  (change) => {
    const f = fixture();
    const opening = f.capture();
    expect(opening?.isCurrent()).toBe(true);
    f[change]();
    expect(opening?.isCurrent()).toBe(false);
  }
);
it('retires immediately on a connection flap, despite the final online state', () => {
  const f = fixture();
  const opening = f.capture();
  f.connection.flap();
  expect(opening?.isCurrent()).toBe(false);
});
it('no transport or opening without committed selection', () => {
  const f = fixture();
  f.selection.retire();
  expect(f.capture()).toBeNull();
});
