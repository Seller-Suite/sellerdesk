// The route tests replace the connection module with this fixture's proof, so load the real factory directly.
const { createConnectionProof } = jest.requireActual<
  typeof import('@/orders/createOrderEntry/connection')
>('@/orders/createOrderEntry/connection');

/**
 * A controllable synthetic connection. It drives the real generation logic, so a flap publishes a new
 * generation exactly as a browser offline/online event pair would. No browser, network or device is used.
 */
export function createFakeConnection(initiallyLive = true) {
  let live = initiallyLive;
  const listeners = new Set<() => void>();
  const proof = createConnectionProof({
    isLive: () => live,
    listen: (notify) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  });
  // Publish a connectivity change the way the browser would.
  function setLive(next: boolean) {
    live = next;
    for (const notify of [...listeners]) notify();
  }
  return {
    proof,
    setLive,
    /** Offline then online in the same tick: an ABA that must not look unchanged. */
    flap() {
      setLive(false);
      setLive(true);
    },
  };
}

export type FakeConnection = ReturnType<typeof createFakeConnection>;

/** The one connection the mounted Orders route reads in route tests. */
export const routeConnection = createFakeConnection();
