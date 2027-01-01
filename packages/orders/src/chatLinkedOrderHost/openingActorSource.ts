import type { ChatOrderActor } from '../chatLinkedOrder';
import type { ActorSource, ProvenActor } from './types';

// What the guarded manual host (one `OrderVisit` per opening) hands the adapter. It stays a plain port:
// the host builds it from `useWorkspaceWriteCapabilities` and its own `verifyWrite`; nothing here imports them.
export type OpeningActorFeed = {
  // The exact opening this feed belongs to (the Orders route's `nextCreateOrderOpenId()` value).
  openId: string;
  // The verified, still-current actor for this opening, or null while the host holds no proof.
  readActor(): ChatOrderActor | null;
  // The host's own `verifyWrite` refresh mapped to an actor; null when it returns no proof.
  refreshActor(signal: AbortSignal): Promise<ChatOrderActor | null>;
};

export type OpeningActorSource = ActorSource & {
  // Report the host's scope identity parts (client, query client, session, user, workspace, member, grants, currency,
  // visit). Any part that is not the same value as before counts as one change, even if fingerprints match.
  noteScope(parts: readonly unknown[]): void;
  // Tell the session a proof may now exist (the hook's read settled). It is not a scope change: no epoch increase.
  notifyProof(): void;
  // Retire the opening for good (host denied, closed or unmounted); counts as one change.
  retire(): void;
};

// Adapt one opening of the guarded host to the session's actor port: the per-visit epoch counts scope changes and
// retirement, and a hook refresh is not a scope change, so it declares no own change.
export function createOpeningActorSource(feed: OpeningActorFeed): OpeningActorSource {
  let epoch = 0;
  let retired = false;
  let lastParts: readonly unknown[] | null = null;
  const listeners = new Set<() => void>();

  // Count one change and tell every listener, even when a listener throws or unsubscribes while running.
  function bump() {
    epoch += 1;
    [...listeners].forEach((listener) => listener());
  }

  return {
    current(openId) {
      if (retired || openId !== feed.openId) return null;
      const actor = feed.readActor();
      return actor?.openId === feed.openId ? actor : null;
    },
    epoch: () => epoch,
    async refresh({ openId, signal }): Promise<ProvenActor | null> {
      if (retired || openId !== feed.openId || signal.aborted) return null;
      const actor = await feed.refreshActor(signal);
      if (!actor || retired || signal.aborted || actor.openId !== feed.openId) return null;
      return { actor, epoch, ownChanges: 0 };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    noteScope(parts) {
      const previous = lastParts;
      lastParts = parts;
      if (retired || !previous) return;
      const changed =
        previous.length !== parts.length || parts.some((part, i) => !Object.is(part, previous[i]));
      if (changed) bump();
    },
    notifyProof() {
      if (!retired) [...listeners].forEach((listener) => listener());
    },
    retire() {
      if (retired) return;
      retired = true;
      bump();
    },
  };
}
