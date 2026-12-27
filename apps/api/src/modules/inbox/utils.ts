import { CLOSING_MS, PROVIDER_SKEW_MS, PREVIEWS, SAFETY_MS, WINDOW_MS } from './constants';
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
export function preview(kind: Message['kind'], content: string, name?: string) {
  return (
    compact(content, 120) ||
    (kind === 'template' && name ? compact('Template: ' + name, 120) : PREVIEWS[kind])
  );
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

// Ignore invalid dates and provider clocks beyond the permitted future skew.
export function providerTime(value: Date | undefined, received: Date) {
  return value && value.getTime() <= received.getTime() + PROVIDER_SKEW_MS ? value : received;
}

// Bind positional values in component order. Repeated slots within a component share a value.
export function validTemplateParams(components: unknown, params: unknown = []) {
  if (
    !Array.isArray(components) ||
    components.length === 0 ||
    !Array.isArray(params) ||
    !params.every((p) => typeof p === 'string' && p.trim())
  )
    return false;
  let count = 0;
  for (const component of components) {
    if (!component || typeof component.type !== 'string') return false;
    const buttons = component.buttons ?? [];
    if (!Array.isArray(buttons)) return false;
    if (
      component.type.toUpperCase() === 'HEADER' &&
      component.format &&
      component.format !== 'TEXT'
    )
      return false;
    for (const text of [component.text, ...buttons.map((b) => b?.url)]) {
      if (text === undefined) continue;
      if (typeof text !== 'string') return false;
      const slots = new Set(Array.from(text.matchAll(/\{\{\s*(\w+)\s*\}\}/g), (m) => m[1]));
      count += slots.size;
    }
  }
  return count === params.length;
}
