import { createManualOrderInputSchema } from '@repo/contracts';
import type { createOrderSubmission } from '@repo/orders';

import type { createRegisteredOrderDispatch } from './registeredOrderDispatch';

type Coordinator = ReturnType<typeof createOrderSubmission>;
type Open = Coordinator['open'];
type Visit = ReturnType<Open>;
type State = ReturnType<Visit['getState']>;
type Dispatch = ReturnType<typeof createRegisteredOrderDispatch>;

/** Adapt the real manual draft submission seam to recovery. Retry means status only, never replay. */
export function createRegisteredOrderCoordinator(dispatch: Dispatch): Coordinator {
  let current: Visit | null = null;
  const open: Open = (_client, scope) => {
    current?.close();
    let state: State = { status: dispatch.isCurrent() ? 'ready' : 'closed' };
    let active = true;
    let running = false;

    function close() {
      active = false;
      if (running || state.status === 'uncertain') dispatch.retire();
      state = { status: 'closed' };
      if (current === visit) current = null;
    }

    function isCurrent(guard: Parameters<Visit['submit']>[1]) {
      return (
        active &&
        current === visit &&
        dispatch.isCurrent() &&
        !!guard &&
        !guard.signal.aborted &&
        guard.isCurrent()
      );
    }

    async function run(
      guard: Parameters<Visit['submit']>[1],
      request: () => ReturnType<Dispatch['submit']>
    ) {
      if (!isCurrent(guard) || running) return;
      running = true;
      state = { status: 'submitting' };
      try {
        const answer = await request();
        if (!isCurrent(guard)) {
          close();
          return;
        }
        state = {
          status:
            answer.status === 'committed'
              ? 'completed'
              : answer.status === 'definitive_not_committed'
                ? 'ready'
                : answer.status === 'invalid'
                  ? 'invalid'
                  : answer.status === 'retired'
                    ? 'closed'
                    : 'uncertain',
        };
      } catch {
        if (isCurrent(guard)) state = { status: 'uncertain' };
        else close();
      } finally {
        running = false;
      }
    }

    const visit: Visit = {
      getState: () => ({ ...state }),
      async submit(input, guard) {
        if (state.status !== 'ready' && state.status !== 'invalid') return;
        if (!isCurrent(guard)) return;
        const parsed = createManualOrderInputSchema.safeParse(input);
        if (!parsed.success || parsed.data.customerId !== scope.customerId) {
          state = { status: 'invalid' };
          return;
        }
        await run(guard, () => dispatch.submit(parsed.data, guard));
      },
      async retry(guard) {
        if (state.status === 'uncertain') await run(guard, () => dispatch.resolve({}, guard));
      },
      close,
      updateScope(next) {
        // The registration is visit-specific; no cross-customer or cross-member retarget.
        if (next !== scope) close();
      },
      // The draft cannot claim an outcome from a local list or a caller-supplied assertion.
      reconcile() {},
    };
    current = visit;
    return visit;
  };
  return { open };
}
