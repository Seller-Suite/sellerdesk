import { resolveSessionAuthority } from './utils';

export type SignOutPhase = 'idle' | 'sending' | 'unknown' | 'checking' | 'confirmed';

type SignOutScope = { userId: string; sessionId: string };
type SessionReaderResult = {
  data?: Parameters<typeof resolveSessionAuthority>[0]['data'];
  error?: unknown;
};

type SignOutDependencies = {
  send: () => Promise<{ data?: { success?: boolean } | null; error?: unknown }>;
  readSession: () => Promise<SessionReaderResult>;
  isLive: () => boolean;
  onConfirmed: () => void;
  refreshSession: () => void;
};

type SignOutLifecycle = {
  snapshot: () => SignOutPhase;
  subscribe: (listener: () => void) => () => void;
  signOut: (dependencies: SignOutDependencies) => Promise<void>;
  reconcile: (dependencies: SignOutDependencies) => Promise<void>;
};

/**
 * One sign-out flight for one actual transport and session. An ambiguous mutation never authorizes
 * another DELETE/POST; only a fresh, coherent authoritative read of the same session does.
 * Only the supplied non-token identity and phase are retained; no credentials, response body or private cache.
 */
export function createSignOutLifecycle(scope: SignOutScope): SignOutLifecycle {
  let phase: SignOutPhase = 'idle';
  let transition = 0;
  const listeners = new Set<() => void>();
  const change = (next: SignOutPhase) => {
    phase = next;
    const ownTransition = ++transition;
    listeners.forEach((listener) => listener());
    return ownTransition;
  };
  function confirm(dependencies: SignOutDependencies) {
    change('confirmed');
    // A result still counts for the old session, but cannot clear a replacement account's cache.
    if (dependencies.isLive()) {
      dependencies.onConfirmed();
      dependencies.refreshSession();
    }
  }
  return {
    snapshot: () => phase,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async signOut(dependencies) {
      if (phase !== 'idle' || !dependencies.isLive()) return;
      const attempt = change('sending');
      // Subscribers are notified synchronously and can retire this opening before dispatch.
      // Nothing was sent yet, so return to idle only if this transition still owns the phase.
      if (transition !== attempt || !dependencies.isLive()) {
        if (transition === attempt) change('idle');
        return;
      }
      try {
        const result = await dependencies.send();
        if (!result.error && result.data?.success === true) {
          confirm(dependencies);
          return;
        }
      } catch {
        // A connection failure is not evidence the server did not revoke the session.
      }
      change('unknown');
    },
    async reconcile(dependencies) {
      if ((phase !== 'unknown' && phase !== 'confirmed') || !dependencies.isLive()) return;
      const previous = phase;
      const attempt = change('checking');
      if (transition !== attempt || !dependencies.isLive()) {
        if (transition === attempt) change(previous);
        return;
      }
      try {
        const result = await dependencies.readSession();
        // Retired reads never settle another visit's uncertain mutation.
        if (!dependencies.isLive()) {
          change(previous);
          return;
        }
        const proof = resolveSessionAuthority({
          data: result.data,
          error: result.error,
          isPending: false,
          isRefetching: false,
        });
        if (proof.kind === 'signed-out') {
          confirm(dependencies);
          return;
        }
        if (
          proof.kind === 'signed-in' &&
          proof.userId === scope.userId &&
          proof.sessionId === scope.sessionId
        ) {
          change('idle');
          return;
        }
        if (proof.kind === 'signed-in') dependencies.refreshSession();
      } catch {
        // Still unknown; no automatic resend or cache clearing.
      }
      change(previous);
    },
  };
}

// Multiple responsive account controls share a flight. The actual auth transport owns the map; the
// exact session distinguishes accounts, and old in-flight/unknown intents survive ordinary remounts.
const byTransport = new WeakMap<object, Map<string, SignOutLifecycle>>();

export function getSignOutLifecycle(transport: object, scope: SignOutScope): SignOutLifecycle {
  let sessions = byTransport.get(transport);
  if (!sessions) {
    sessions = new Map();
    byTransport.set(transport, sessions);
  }
  const key = JSON.stringify([scope.userId, scope.sessionId]);
  let lifecycle = sessions.get(key);
  if (!lifecycle) {
    lifecycle = createSignOutLifecycle(scope);
    sessions.set(key, lifecycle);
  }
  return lifecycle;
}
