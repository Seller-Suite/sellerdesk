import type { InboxLifecyclePort } from './types';

/** The host owns each current-state proof and its subscription. Undefined is not an affirmative proof. */
export type InboxLifecycleProof = {
  read: () => boolean | undefined;
  subscribe: (listener: () => void) => () => void;
};

/** Composes verified connectivity, app/browser visibility and the current Inbox route focus without global listeners. */
export function createInboxLifecyclePort({
  network,
  appVisible,
  routeFocused,
}: {
  network: InboxLifecycleProof;
  appVisible: InboxLifecycleProof;
  routeFocused: InboxLifecycleProof;
}): InboxLifecyclePort {
  return {
    read: () => ({
      online: network.read() === true,
      visible: appVisible.read() === true && routeFocused.read() === true,
    }),
    subscribe(listener) {
      const removers = [network, appVisible, routeFocused].map((proof) =>
        proof.subscribe(listener)
      );
      return () => removers.forEach((remove) => remove());
    },
  };
}
