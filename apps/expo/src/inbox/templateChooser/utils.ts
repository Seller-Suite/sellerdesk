import { ApiError } from '@repo/api-client';
import type { ApprovedTemplate } from '@repo/contracts';

import { TEMPLATE_MAX_RETRIES, TEMPLATE_REFUSAL_STATUSES } from './constants';
import { templateChooserStrings as strings } from './strings';
import type { TemplateChooserTarget } from './types';

// Turn a failed load into the message to show and whether trying again can help.
export function describeLoadError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return { message: strings.errorUnauthorized, retryable: false };
    if (error.status === 403) return { message: strings.errorForbidden, retryable: false };
    if (error.status === 404 && error.code === 'workspace_not_found')
      return { message: strings.noPermission, retryable: false };
    if (error.status === 404) return { message: strings.errorChannelGone, retryable: false };
  }
  return { message: strings.errorGeneric, retryable: true };
}

// Retry only server-side or network failures, and only a bounded number of times.
export function shouldRetryLoad(failureCount: number, error: unknown) {
  const clientError = error instanceof ApiError && error.status >= 400 && error.status < 500;
  const retired = error instanceof RetiredVisitError;
  return !clientError && !retired && failureCount < TEMPLATE_MAX_RETRIES;
}

// Explain why a template cannot be used yet, or undefined when it can.
export function unsupportedMessage(template: Pick<ApprovedTemplate, 'unsupportedReason'>) {
  if (template.unsupportedReason === 'unsupported_header') return strings.unsupportedHeader;
  return template.unsupportedReason ? strings.unsupportedContent : undefined;
}

// Say when the channel's templates were last synced, in the viewer's own locale.
export function formatSyncedAt(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

// True only for a real server refusal (401, 403 or 404); aborts and transient failures are not refusals.
export function isTemplateReadRefusal(error: unknown) {
  return error instanceof ApiError && TEMPLATE_REFUSAL_STATUSES.includes(error.status);
}

/** Raised inside a query when its visit was retired, so nothing is dispatched or accepted for it. */
export class RetiredVisitError extends Error {
  constructor() {
    super('The template chooser visit is no longer current.');
    this.name = 'RetiredVisitError';
  }
}

// True when every part of the target is a real, non-blank identity.
export function isCompleteTarget(target: TemplateChooserTarget) {
  return [target.consumerId, target.conversationId, target.openingId].every(
    (part) => typeof part === 'string' && part.trim().length > 0
  );
}

// Name one authorization visit: the session, transport revision, workspace, permissions, channel and opening
// (consumer, conversation, opening id) it is bound to.
export function buildScopeKey(parts: {
  userId: string;
  sessionId: string;
  revision: number;
  workspaceId: string;
  permissions: readonly string[];
  channelId: string;
  target: TemplateChooserTarget;
}) {
  return JSON.stringify([
    parts.userId,
    parts.sessionId,
    parts.revision,
    parts.workspaceId,
    [...parts.permissions].sort(),
    parts.channelId,
    [parts.target.consumerId, parts.target.conversationId, parts.target.openingId],
  ]);
}
