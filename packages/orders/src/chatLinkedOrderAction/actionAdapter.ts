import { USER_INTENT_ACTIONS } from '../chatLinkedOrderHost/constants';
import type {
  ChatLinkedHostView,
  ChatLinkedLaunchResult,
  ChatLinkedOrderSession,
  ChatLinkSeam,
  LaunchBinding,
} from '../chatLinkedOrderHost/types';
import { createUserIntent } from '../chatLinkedOrderHost/utils';
import type { ChatLinkedOrderActionAdapter, ChatLinkedOrderActionState } from './types';

const CLOSED_VIEW: ChatLinkedHostView = Object.freeze({ phase: 'closed' });

const IDLE_STATE: ChatLinkedOrderActionState = Object.freeze({
  view: Object.freeze({ phase: 'idle' as const }),
  openId: null,
  seam: null,
});

// Compose the Launch press onto one host session. It owns no policy: every check, refusal and the single
// linked input stay in the session; this only mints each press proof and hands the draft a bound seam.
export function createChatLinkedOrderAction(
  session: ChatLinkedOrderSession
): ChatLinkedOrderActionAdapter & { dispose(): void } {
  const listeners = new Set<() => void>();
  let binding: LaunchBinding | null = null;
  let seam: ChatLinkSeam | null = null;
  let seamGeneration = 0;
  // A refused press or a dismissed launch leaves the session's own view behind, so the seller-visible view
  // is kept here until the next press replaces it.
  let override: ChatLinkedHostView | null = null;
  let state: ChatLinkedOrderActionState = IDLE_STATE;

  // Build the seam once per launch, bound to that launch's exact binding.
  function buildSeam(bound: LaunchBinding, customerId: string): ChatLinkSeam {
    return Object.freeze({
      customerId,
      review: (input, press, readStatus) => session.reviewDraft(bound, press, input, readStatus).ok,
      discard: () => session.discardReview(bound),
      attach: async (input, press, readStatus) => {
        const result = await session.attachForSubmit(bound, press, input, readStatus);
        return result.ok ? result.input : null;
      },
      confirmDispatch: (input, readStatus) => session.confirmDispatch(bound, input, readStatus).ok,
    });
  }

  // Derive the next immutable state, keeping the same object when nothing visible changed.
  function recompute() {
    const view = override ?? session.getView();
    let nextSeam: ChatLinkSeam | null = null;
    if (view.phase === 'ready' && binding && view.generation === binding.generation) {
      if (!seam || seamGeneration !== binding.generation) {
        seam = buildSeam(binding, view.customer.customerId);
        seamGeneration = binding.generation;
      }
      nextSeam = seam;
    } else {
      seam = null;
    }
    const openId =
      view.phase === 'awaitingActor' || view.phase === 'reading' || view.phase === 'ready'
        ? view.openId
        : null;
    if (state.view === view && state.openId === openId && state.seam === nextSeam) return;
    state = Object.freeze({ view, openId, seam: nextSeam });
    listeners.forEach((listener) => listener());
  }

  const stopSession = session.subscribe(recompute);

  // Start one launch. The press proof is minted here, inside the handler the seller's press calls.
  function press(conversationId: string): ChatLinkedLaunchResult {
    seam = null;
    override = null;
    const result = session.launch(createUserIntent(USER_INTENT_ACTIONS.LAUNCH), conversationId);
    if (result.ok) {
      binding = result.binding;
    } else {
      // A refused press still ends any earlier launch, so none is left running unseen behind the refusal.
      if (binding) session.close(binding);
      binding = null;
      override = Object.freeze({ phase: 'refused' as const, reason: result.reason });
    }
    recompute();
    return result;
  }

  // Retire the current launch; a retained seam or binding from it can no longer act.
  function close() {
    const closing = binding;
    binding = null;
    if (closing) session.close(closing);
    override = CLOSED_VIEW;
    seam = null;
    recompute();
  }

  // Close the launch and stop listening to the session.
  function dispose() {
    close();
    stopSession();
    listeners.clear();
  }

  return {
    press,
    close,
    dispose,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
