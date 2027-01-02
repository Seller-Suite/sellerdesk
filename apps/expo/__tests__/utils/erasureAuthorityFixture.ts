import { createApiClient } from '@repo/api-client';
import { type Permission } from '@repo/contracts';
import { AppState } from 'react-native';

export const ERASURE_TEST_MEMBER = '22222222-2222-4222-8222-222222222222';
export const ERASURE_TEST_USER = '33333333-3333-4333-8333-333333333333';
const reply = (value: unknown) =>
  Response.json(value, { headers: { 'Cache-Control': 'private, no-store' } });

/** Synthetic transport only for the existing profile member proof and parallel existing features.
 * The separate erasure tests still own their held read/refusal doubles. */
export function createErasureFeatureTransport(
  readWorkspace: () => { id: string; permissions: string[] } | undefined,
  readUser: () => string | undefined
) {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const workspace = readWorkspace();
    if (!workspace) throw new Error('Unexpected no-workspace synthetic request');
    const base = `/api/workspaces/${workspace.id}`;
    const actor = { workspaceId: workspace.id, memberId: ERASURE_TEST_MEMBER, userId: readUser() };
    if (url.pathname === base + '/write-capabilities' && method === 'GET')
      return reply({
        workspaceId: workspace.id,
        memberId: ERASURE_TEST_MEMBER,
        currency: 'INR',
        permissions: workspace.permissions as Permission[],
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    if (!url.pathname.startsWith(base + '/inbox/customers/'))
      throw new Error('Unexpected synthetic request');
    const [customerId, ...suffix] = url.pathname
      .slice((base + '/inbox/customers/').length)
      .split('/');
    const action = suffix.join('/');
    if (action === 'profile/actor-bound' && method === 'POST')
      return reply({
        ...actor,
        customerId,
        version: 4,
        displayName: 'TEST-ONLY customer',
        locationLabel: null,
      });
    if (action === 'tags' && method === 'GET')
      return reply({ actor, customerId, customerVersion: 4, items: [], nextCursor: null });
    if (action === 'notes/actor-bound' && method === 'POST')
      return reply({
        workspaceId: workspace.id,
        memberId: ERASURE_TEST_MEMBER,
        customerId,
        items: [],
        nextCursor: null,
      });
    throw new Error('Unexpected synthetic read or mutation');
  };
  return { fetch, client: () => createApiClient('https://synthetic.invalid', { fetch }) };
}

/** Explicit positive synthetic foreground, native proof comes from the existing route fixture. */
export function installErasureForegroundFixture() {
  const replacements: [object, string, PropertyDescriptor | undefined][] = [];
  function put(object: object, key: string, value: unknown) {
    replacements.push([object, key, Object.getOwnPropertyDescriptor(object, key)]);
    Object.defineProperty(object, key, { value, configurable: true, writable: true });
  }
  put(AppState, 'currentState', 'active');
  put(navigator, 'onLine', true);
  put(globalThis, 'document', {
    visibilityState: 'visible',
    hasFocus: () => true,
    activeElement: null,
    contains: () => true,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    body: { style: {} },
    documentElement: { dataset: {} },
  });
  put(globalThis, 'addEventListener', jest.fn());
  put(globalThis, 'removeEventListener', jest.fn());
  return () => {
    for (const [object, key, descriptor] of replacements.reverse()) {
      if (descriptor) Object.defineProperty(object, key, descriptor);
      else Reflect.deleteProperty(object, key);
    }
  };
}
