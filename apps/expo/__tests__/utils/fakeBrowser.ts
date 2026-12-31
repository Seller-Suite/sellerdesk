// A minimal in-memory browser for Jest: it makes Platform.OS 'web' and installs a document whose keydown listeners a test can
// drive. It stands in for real keyboard events only; it is not a browser, so focus movement and layout are never exercised.
import { Platform } from 'react-native';

type KeyListener = (event: { key: string }) => void;

/** Switches to web and returns a handle that delivers key presses to keydown listeners and restores native when done. */
export function installFakeBrowser() {
  const platform = jest.replaceProperty(Platform, 'OS', 'web');
  const listeners = new Map<string, Set<KeyListener>>();
  const fakeDocument = {
    activeElement: null,
    contains: () => true,
    addEventListener: (type: string, listener: KeyListener) => {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
    },
    removeEventListener: (type: string, listener: KeyListener) => {
      listeners.get(type)?.delete(listener);
    },
    body: { style: { overflow: '' }, addEventListener: jest.fn(), removeEventListener: jest.fn() },
    documentElement: { dataset: {} },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
    writable: true,
  });

  return {
    /** Delivers one key to every keydown listener, as a keydown on the document would. */
    pressKey(key: string) {
      for (const listener of [...(listeners.get('keydown') ?? [])]) listener({ key });
    },
    /** The page scroll lock an open overlay holds on the body, which is empty when none is open. */
    bodyOverflow: () => fakeDocument.body.style.overflow,
    /** Counts the keydown listeners still registered, to prove a closed overlay released its own. */
    keydownListenerCount: () => listeners.get('keydown')?.size ?? 0,
    /** Returns the process to native with no document. */
    restore() {
      platform.restore();
      Reflect.deleteProperty(globalThis, 'document');
    },
  };
}

/** The props of the React Native Modal host around a rendered node, so a test can call its native back request. */
export function modalPropsAround(node: { props: Record<string, unknown>; parent: unknown }) {
  let current = node as { props: Record<string, unknown>; parent: unknown } | null;
  while (current && !('visible' in current.props)) {
    current = current.parent as typeof current;
  }
  if (!current) throw new Error('No React Native Modal wraps this node.');
  return current.props;
}
