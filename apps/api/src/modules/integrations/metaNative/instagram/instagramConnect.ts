import {
  CHANNEL_TRANSITIONS,
  CONNECT_STATE_TTL_MS,
  INSTAGRAM_HANDLE_PATTERN,
  MAX_ID_LENGTH,
} from './constants';
import type {
  ChannelState,
  InstagramAccount,
  InstagramChannelEvent,
  InstagramConnectAttempt,
  InstagramConnectClaim,
  InstagramConnectPlan,
} from './types';

// Accept only numeric Instagram account ids within the local id budget.
function isInstagramAccountId(value: string) {
  return value.length >= 1 && value.length <= MAX_ID_LENGTH && /^\d+$/.test(value);
}

/**
 * Pure state check for a stored connect attempt. Unreadable or future-dated times fail closed first
 * (both clocks are server-owned, so no skew tolerance applies), then expiry is checked so an old
 * attempt fails before any other rule, and a used attempt can never be replayed.
 */
export function checkInstagramConnectAttempt(
  attempt: InstagramConnectAttempt,
  claim: InstagramConnectClaim,
  now: Date
) {
  const ageMs = now.getTime() - attempt.createdAt.getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0)
    return { ok: false, reason: 'invalid_attempt' } as const;
  if (ageMs >= CONNECT_STATE_TTL_MS) return { ok: false, reason: 'expired' } as const;
  if (attempt.usedAt) return { ok: false, reason: 'already_used' } as const;
  if (attempt.workspaceId !== claim.workspaceId)
    return { ok: false, reason: 'wrong_workspace' } as const;
  if (attempt.memberId !== claim.memberId) return { ok: false, reason: 'wrong_member' } as const;
  return { ok: true } as const;
}

/**
 * Plan the channel write for a synthetic account read. A reconnect must keep the same account id
 * so one channel can never be silently repointed at another Instagram account. No token is
 * handled here: code exchange, token storage and the database write stay in the staged callback.
 */
export function planInstagramChannelConnect(input: {
  attempt: InstagramConnectAttempt;
  claim: InstagramConnectClaim;
  now: Date;
  account: InstagramAccount;
  existing: { providerIdentityRef: string } | null;
}): InstagramConnectPlan {
  const state = checkInstagramConnectAttempt(input.attempt, input.claim, input.now);
  if (!state.ok) return state;
  if (
    !isInstagramAccountId(input.account.id) ||
    !INSTAGRAM_HANDLE_PATTERN.test(input.account.handle)
  )
    return { ok: false, reason: 'invalid_account' };
  if (input.existing && input.existing.providerIdentityRef !== input.account.id)
    return { ok: false, reason: 'wrong_account' };
  return {
    ok: true,
    action: input.existing ? 'reconnect' : 'create',
    channel: {
      type: 'instagram',
      providerIdentityRef: input.account.id,
      handle: input.account.handle,
      status: 'connected',
      statusReason: null,
    },
  };
}

/** Apply one health event to a channel state; returns null when the event is not valid from there. */
export function nextInstagramChannelState(
  current: ChannelState,
  event: InstagramChannelEvent
): ChannelState | null {
  return CHANNEL_TRANSITIONS[current][event] ?? null;
}
