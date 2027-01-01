import type { UserIntent, UserIntentAction } from './types';

const intentActions = new WeakMap<UserIntent, UserIntentAction>();
const spentIntents = new WeakSet<UserIntent>();

// Mint the proof a control press hands to the session. Call it only inside that press handler.
export function createUserIntent(action: UserIntentAction): UserIntent {
  const intent = Object.freeze({}) as UserIntent;
  intentActions.set(intent, action);
  return intent;
}

// Spend an intent for one action. Returns 'ok', or why it cannot be used (unknown, wrong action, already spent).
export function spendUserIntent(
  intent: UserIntent | null | undefined,
  action: UserIntentAction
): 'ok' | 'invalid' | 'used' {
  const recorded = intent ? intentActions.get(intent) : undefined;
  if (!intent || recorded !== action) return 'invalid';
  if (spentIntents.has(intent)) return 'used';
  spentIntents.add(intent);
  return 'ok';
}
