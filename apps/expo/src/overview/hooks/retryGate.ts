import type { PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import type { OverviewReadState } from '../types';

export type OverviewReadName = 'capabilities' | 'readiness';

/** The identity a retry was built for, captured when its render happened. */
export type RetryBinding = {
  client: unknown;
  scopeKey: string;
  workspaceId: string;
  visit: PrivateReadVisit;
};

/** What is current right now, published after every render. */
export type CurrentProof = {
  client: unknown;
  scopeKey: string;
  workspaceId: string;
  live: boolean;
  readinessAllowed: boolean;
  kinds: Record<OverviewReadName, OverviewReadState<unknown>['kind']>;
};

/**
 * Decides whether a retained retry may still dispatch. It remembers whether the view is mounted and the proof of
 * the newest render, and allows a retry only when the retry's own identity (client, scope, business, visit) is the
 * current one, the view is live and online, the visit is not closed, readiness is still permitted for the readiness
 * retry, and that read is in the failed state right now.
 */
export function createRetryGate() {
  let mounted = false;
  let current: CurrentProof | null = null;
  return {
    // Records whether the view is on screen; a left view allows nothing.
    setMounted(value: boolean) {
      mounted = value;
    },
    // Publishes what is current after a render.
    publish(proof: CurrentProof) {
      current = proof;
    },
    // Tells whether a retry built for `bound` may dispatch the read `name` now.
    allows(bound: RetryBinding, name: OverviewReadName): boolean {
      if (!mounted || !current || !bound.visit.isCurrent()) return false;
      if (current.client !== bound.client || current.scopeKey !== bound.scopeKey) return false;
      if (current.workspaceId !== bound.workspaceId || !current.live) return false;
      if (name === 'readiness' && !current.readinessAllowed) return false;
      return current.kinds[name] === 'error';
    },
  };
}
