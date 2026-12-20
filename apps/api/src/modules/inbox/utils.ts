import { CLOSING_MS, PREVIEWS, SAFETY_MS, WINDOW_MS } from './constants';
import type { Conversation, Message } from './types';

// Use only customer provider time, with a conservative dispatch margin.
export function replyWindow(incoming: Date | null, now: Date) {
  if (!incoming) return { status: 'expired', expiresAt: null };
  const expiresAt = new Date(incoming.getTime() + WINDOW_MS - SAFETY_MS);
  const remaining = expiresAt.getTime() - now.getTime();
  return {
    expiresAt,
    status: remaining <= 0 ? 'expired' : remaining <= CLOSING_MS ? 'closing_soon' : 'open',
  };
}

// Preserve manual flags independently of the automatic waiting state.
export function actionState(
  row: Pick<
    Conversation,
    | 'status'
    | 'lastIncomingSeq'
    | 'lastHumanReplySeq'
    | 'needsActionClearedThroughSeq'
    | 'needsActionManual'
  >
) {
  const needsActionAuto =
    row.lastIncomingSeq > row.lastHumanReplySeq &&
    row.lastIncomingSeq > row.needsActionClearedThroughSeq;
  const needsAction =
    (row.status === 'open' || row.status === 'pending') &&
    (row.needsActionManual || needsActionAuto);
  const needsActionReason: Conversation['needsActionReason'] = !needsAction
    ? null
    : row.needsActionManual
      ? 'manual'
      : 'customer_waiting';
  return { needsAction, needsActionAuto, needsActionReason };
}

// Allow late positive receipts to correct a failure without regressing reads.
export function advances(
  current: Message['deliveryStatus'],
  next: Exclude<Message['deliveryStatus'], null | 'pending'>
) {
  if (!current || current === 'pending') return true;
  if (next === 'read') return current !== 'read';
  if (next === 'delivered') return current === 'sent' || current === 'failed';
  return next === 'failed' && current === 'sent';
}

// Keep Unicode code points intact while limiting public projections.
export function compact(value: string, length: number) {
  return Array.from(value.replace(/\s+/gu, ' ').trim()).slice(0, length).join('');
}

// Supply a readable fallback for captionless messages.
export function preview(kind: Message['kind'], content: string) {
  return compact(content, 120) || PREVIEWS[kind];
}

// Apply the same normalization to stored text and search input.
export function normalize(value: string) {
  return compact(value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase(), 600);
}

// Escape literal search terms, including wildcard characters.
export function searchPattern(value: string) {
  let term = normalize(value).replace(/^@/, '');
  if (/^[+()\d -]+$/.test(term)) term = term.replace(/\D/g, '');
  if (Array.from(term).length < 3 || Array.from(term).length > 100)
    throw new Error('validation_failed');
  return '%' + term.replace(/[\\%_]/g, '\\$&') + '%';
}
