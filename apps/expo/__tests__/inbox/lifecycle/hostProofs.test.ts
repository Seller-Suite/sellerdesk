import {
  createInboxFocusProof,
  createInboxHostPort,
  createInboxNetworkProof,
  createInboxSelectionProof,
} from '@/inbox/lifecycle/hostProofs';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { onlineManager } from '@tanstack/react-query';

const client = {};
const expected = {
  userId: 'user-1',
  sessionId: 'session-1',
  client,
  workspaceId: 'workspace-a',
  permissionFingerprint: 'inbox.read',
  generation: 1,
};
const authority = { userId: 'user-1', sessionId: 'session-1', client };

const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
beforeEach(() =>
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } })
);
afterEach(() => {
  onlineManager.setOnline(true);
  if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
  else Reflect.deleteProperty(globalThis, 'navigator');
});

it('reads and follows the query client online state and removes its listener', () => {
  const proof = createInboxNetworkProof();
  const listener = jest.fn();
  const unsubscribe = proof.subscribe(listener);
  expect(proof.read()).toBe(true);
  onlineManager.setOnline(false);
  expect(proof.read()).toBe(false);
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
  onlineManager.setOnline(true);
  expect(listener).toHaveBeenCalledTimes(1);
});

it('refuses initially offline or unknown browser connectivity even when query manager starts online', () => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  expect(createInboxNetworkProof().read()).toBe(false);
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  expect(createInboxNetworkProof().read()).toBe(false);
});

it('notifies the offline-start browser reconnect even when the query manager was already online', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const browserEvents = new EventTarget();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browserEvents });
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });
    onlineManager.setOnline(true);
    const proof = createInboxNetworkProof();
    const listener = jest.fn();
    const stop = proof.subscribe(listener);
    expect(proof.read()).toBe(false);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    browserEvents.dispatchEvent(new Event('online'));
    expect(proof.read()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    browserEvents.dispatchEvent(new Event('online'));
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

it('notifies a focus change only when the value changes', () => {
  const focus = createInboxFocusProof(true);
  const listener = jest.fn();
  const unsubscribe = focus.subscribe(listener);
  focus.set(true);
  expect(listener).not.toHaveBeenCalled();
  focus.set(false);
  expect(focus.read()).toBe(false);
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
  focus.set(true);
  expect(listener).toHaveBeenCalledTimes(1);
});

describe('selection proof', () => {
  it('blocks a host without a selection proof', () => {
    expect(createInboxSelectionProof(undefined, expected).read()).toBe(false);
  });

  it('needs a committed receipt for this workspace, permission set and actor', () => {
    const controller = createWorkspaceSelectionProof();
    const proof = createInboxSelectionProof(controller.proof, expected);
    expect(proof.read()).toBe(false);
    controller.commit('workspace-a', 'inbox.read', authority);
    expect(proof.read()).toBe(true);
    controller.commit('workspace-b', 'inbox.read', authority);
    expect(proof.read()).toBe(false);
    controller.commit('workspace-a', 'inbox.read,inbox.reply', authority);
    expect(proof.read()).toBe(false);
    controller.commit('workspace-a', 'inbox.read', { ...authority, userId: 'user-2' });
    expect(proof.read()).toBe(false);
    controller.commit('workspace-a', 'inbox.read', { ...authority, sessionId: 'session-2' });
    expect(proof.read()).toBe(false);
    controller.commit('workspace-a', 'inbox.read', { ...authority, client: {} });
    expect(proof.read()).toBe(false);
    controller.commit('workspace-a', 'inbox.read', null);
    expect(proof.read()).toBe(false);
    controller.commit('workspace-a', 'inbox.read', authority);
    expect(proof.read()).toBe(false);
    controller.retire();
    expect(proof.read()).toBe(false);
  });

  it('forwards selection changes to subscribers until removed', () => {
    const controller = createWorkspaceSelectionProof();
    const proof = createInboxSelectionProof(controller.proof, expected);
    const listener = jest.fn();
    const unsubscribe = proof.subscribe(listener);
    controller.commit('workspace-a', 'inbox.read', authority);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    controller.retire();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

it('reports not visible when either the route focus or the selection is missing', () => {
  const controller = createWorkspaceSelectionProof();
  const focus = createInboxFocusProof(true);
  const port = createInboxHostPort({
    focus,
    selection: createInboxSelectionProof(controller.proof, expected),
  });
  const listener = jest.fn();
  const stop = port.subscribe(listener);
  expect(port.read().visible).toBe(false);
  controller.commit('workspace-a', 'inbox.read', authority);
  expect(listener).toHaveBeenCalled();
  focus.set(false);
  expect(port.read().visible).toBe(false);
  focus.set(true);
  stop();
});
