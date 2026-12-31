import { createInboxAppVisibilityProof } from '@/inbox/lifecycle/appVisibility';
import { AppState, Platform } from 'react-native';

it('native visibility requires explicit active app state and cleans up the exact listener', () => {
  const previousState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
  const previousPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  Object.defineProperty(AppState, 'currentState', {
    value: null,
    configurable: true,
    writable: true,
  });
  const remove = jest.fn();
  const subscribe = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove });
  try {
    const proof = createInboxAppVisibilityProof();
    expect(proof.read()).toBe(false);
    const listener = jest.fn();
    const unsubscribe = proof.subscribe(listener);
    expect(subscribe).toHaveBeenCalledWith('change', listener);
    AppState.currentState = 'active';
    expect(proof.read()).toBe(true);
    AppState.currentState = 'inactive';
    expect(proof.read()).toBe(false);
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {
    subscribe.mockRestore();
    if (previousState) Object.defineProperty(AppState, 'currentState', previousState);
    if (previousPlatform) Object.defineProperty(Platform, 'OS', previousPlatform);
  }
});

it('web requires a visible and focused document and removes each event listener', () => {
  const previousPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const doc = {
    visibilityState: 'visible',
    hasFocus: jest.fn(() => true),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
  const win = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
  Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
  try {
    const proof = createInboxAppVisibilityProof();
    expect(proof.read()).toBe(true);
    const listener = jest.fn();
    const unsubscribe = proof.subscribe(listener);
    expect(doc.addEventListener).toHaveBeenCalledWith('visibilitychange', listener);
    expect(win.addEventListener.mock.calls).toEqual([
      ['focus', listener],
      ['blur', listener],
    ]);
    doc.visibilityState = 'hidden';
    expect(proof.read()).toBe(false);
    doc.visibilityState = 'visible';
    doc.hasFocus.mockReturnValue(false);
    expect(proof.read()).toBe(false);
    unsubscribe();
    expect(doc.removeEventListener).toHaveBeenCalledWith('visibilitychange', listener);
    expect(win.removeEventListener.mock.calls).toEqual([
      ['focus', listener],
      ['blur', listener],
    ]);
  } finally {
    if (previousPlatform) Object.defineProperty(Platform, 'OS', previousPlatform);
    Object.defineProperty(
      globalThis,
      'document',
      previousDocument ?? { value: undefined, configurable: true }
    );
    Object.defineProperty(
      globalThis,
      'window',
      previousWindow ?? { value: undefined, configurable: true }
    );
  }
});
