// Keyboard listener shape that the overlay registers on the document.
export type FakeKeyListener = (event: { key: string }) => void;

// In-memory stand-in for the browser document: records keydown listeners, the focused element and body overflow.
export type FakeDocument = {
  activeElement: unknown;
  body: { style: { overflow: string } };
  contains: (node: unknown) => boolean;
  addEventListener: (type: string, listener: FakeKeyListener) => void;
  removeEventListener: (type: string, listener: FakeKeyListener) => void;
  pressKey: (key: string) => void;
  listenerCount: () => number;
};

// Installs an in-memory document on the global object so overlay code that checks for a DOM sees one.
export function installFakeDocument(): FakeDocument {
  const listeners = new Set<FakeKeyListener>();

  const fakeDocument: FakeDocument = {
    activeElement: null,
    body: { style: { overflow: '' } },
    contains: () => true,
    // Records a keydown listener, as the overlay registers for Escape.
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    // Forgets a keydown listener, as the overlay does when it closes.
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
    // Delivers one key to every registered listener, as a keydown on the document would.
    pressKey: (key) => {
      [...listeners].forEach((listener) => listener({ key }));
    },
    listenerCount: () => listeners.size,
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
    writable: true,
  });

  return fakeDocument;
}

// Removes the in-memory document so later tests start without a DOM, as on native.
export function removeFakeDocument(): void {
  Reflect.deleteProperty(globalThis, 'document');
}
