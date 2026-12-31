import { UserRole } from '@repo/contracts';

import {
  asRootSessionAtom,
  createRootSessionAuthority,
  readRootSessionProof,
  createRootProofCommitGate,
} from '@/auth/rootSessionAuthority';

const snapshot = (id = 'a', sessionId = 'session-a', role = UserRole.USER, verified = true) => ({
  data: { user: { id, role, emailVerified: verified }, session: { id: sessionId, userId: id } },
  isPending: false,
  isRefetching: false,
  error: null,
});
function atom(initial: unknown) {
  let value = initial;
  const callbacks = new Set<() => void>();
  return {
    get: () => value,
    listen: (listener: () => void) => {
      callbacks.add(listener);
      return () => {
        callbacks.delete(listener);
      };
    },
    publish(next: unknown) {
      value = next;
      callbacks.forEach((listener) => listener());
    },
    callbacks,
  };
}

describe('event-time root session authority', () => {
  it.each([
    undefined,
    null,
    7,
    {},
    { get: () => undefined },
    { get: false, listen: () => undefined },
  ])('does not invent a session source for %p', (value) => {
    expect(asRootSessionAtom(value)).toBeUndefined();
    const store = createRootSessionAuthority(asRootSessionAtom(value));
    expect(store.getSnapshot().authority.kind).toBe('unsettled');
    expect(store.getServerSnapshot().access).toBeUndefined();
    const stop = store.subscribe(jest.fn());
    stop();
  });

  it.each([
    undefined,
    1,
    {},
    { data: null },
    { ...snapshot(), isRefetching: undefined },
    { ...snapshot(), data: { user: { id: 7 }, session: { id: 's', userId: 7 } } },
  ])('fails closed for malformed or incomplete atom snapshot %p', (value) => {
    expect(readRootSessionProof(value).authority.kind).toBe('unsettled');
    expect(readRootSessionProof(value).access).toBeUndefined();
  });

  it('assigns separate identity and readiness epochs; same-actor gap retires the proof without retiring provider identity', () => {
    const source = atom(snapshot());
    expect(asRootSessionAtom(source)).toBe(source);
    const store = createRootSessionAuthority(source);
    const first = store.getSnapshot();
    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);
    source.publish({ ...snapshot(), isRefetching: true });
    const gap = store.getSnapshot();
    expect(gap.authority.kind).toBe('unsettled');
    expect(gap.identityEpoch).toBe(first.identityEpoch);
    source.publish(snapshot());
    const recovered = store.getSnapshot();
    expect(recovered).not.toBe(first);
    expect(recovered.epoch).toBeGreaterThan(gap.epoch);
    expect(recovered.identityEpoch).toBe(first.identityEpoch);
    expect(store.getSnapshot()).toBe(recovered);
    source.publish(snapshot());
    expect(store.getSnapshot()).toBe(recovered);
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    expect(source.callbacks.size).toBe(0);
  });

  it('observes actual A→B→A and settled logout even if the UI never rendered those intermediate values', () => {
    const source = atom(snapshot());
    const store = createRootSessionAuthority(source);
    const first = store.getSnapshot();
    const unsubscribe = store.subscribe(jest.fn());
    source.publish(snapshot('b', 'session-b'));
    source.publish(snapshot());
    const final = store.getSnapshot();
    expect(final.identityEpoch).toBe(first.identityEpoch + 2);
    source.publish({ ...snapshot(), data: null });
    expect(store.getSnapshot().authority.kind).toBe('signed-out');
    expect(store.getSnapshot().identityEpoch).toBe(final.identityEpoch + 1);
    unsubscribe();
  });

  it('retains provider identity but retires route proof on effective admin changes', () => {
    const source = atom(snapshot('a', 'session-a', UserRole.ADMIN, false));
    const store = createRootSessionAuthority(source);
    const first = store.getSnapshot();
    expect(first.access?.canUseAdmin).toBe(false);
    source.publish(snapshot('a', 'session-a', UserRole.ADMIN, true));
    const admin = store.getSnapshot();
    expect(admin.access?.canUseAdmin).toBe(true);
    expect(admin.identityEpoch).toBe(first.identityEpoch);
    expect(admin.epoch).toBeGreaterThan(first.epoch);
    source.publish(snapshot('a', 'session-a', UserRole.USER, true));
    expect(store.getSnapshot().access?.canUseAdmin).toBe(false);
  });

  it('fails closed when the actual SDK store throws during a new read', () => {
    const source = atom(snapshot());
    const store = createRootSessionAuthority(source);
    expect(store.getSnapshot().authority.kind).toBe('signed-in');
    jest.spyOn(source, 'get').mockImplementation(() => {
      throw new Error('synthetic failure');
    });
    expect(store.getSnapshot().authority.kind).toBe('unsettled');
  });
});

it('publishes a new opening only after the explicit committed-retirement boundary', () => {
  const source = atom(snapshot());
  const store = createRootSessionAuthority(source);
  const first = store.getSnapshot();
  const gate = createRootProofCommitGate(first);
  const listener = jest.fn();
  const unsubscribe = gate.subscribe(listener);
  source.publish({ ...snapshot(), isPending: true });
  store.getSnapshot();
  source.publish(snapshot());
  const next = store.getSnapshot();
  expect(gate.getSnapshot()).toBe(first);
  expect(next).not.toBe(first);
  gate.publish(next);
  expect(gate.getSnapshot()).toBe(next);
  gate.publish(next);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(gate.getServerSnapshot()).toBeUndefined();
  unsubscribe();
});
