/** One customer revision visit shared by profile and tag writes. No transport or live authority is
 * assumed here: the actual route must provide current root/session/selection/connection proof. */
export function createCustomerFeaturesAuthority(isCurrent: () => boolean) {
  type Status = 'ready' | 'saving' | 'reload' | 'refused' | 'retired';
  let status: Status = 'ready';
  let claim: object | null = null;
  const listeners = new Set<() => void>();
  function publish(next: Status) {
    status = next;
    listeners.forEach((listener) => listener());
  }
  return {
    getSnapshot: () => status,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    claim: () => {
      if (status !== 'ready' || !isCurrent()) return null;
      claim = {};
      publish('saving');
      return claim;
    },
    finish: (token: object, outcome: 'ready' | 'reload') => {
      if (claim !== token) return;
      claim = null;
      if (status !== 'saving') return;
      publish(isCurrent() ? outcome : 'reload');
    },
    /** Refusal has visit-wide effect; a later retired async request must not revive old controls. */
    refuse: () => {
      claim = null;
      publish('refused');
    },
    /** Retire even on temporary focus transitions. A pending write is never assumed to have failed. */
    retire: () => {
      if (status === 'refused' || status === 'reload') return;
      publish(status === 'saving' ? 'reload' : 'retired');
    },
    canRead: () => isCurrent() && (status === 'ready' || status === 'saving'),
    canReload: () => isCurrent() && status === 'reload',
  };
}
export type CustomerFeaturesAuthority = ReturnType<typeof createCustomerFeaturesAuthority>;
