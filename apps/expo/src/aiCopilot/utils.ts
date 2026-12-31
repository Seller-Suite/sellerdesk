import { ApiError, AiProposalScopeError } from '@repo/api-client';
import {
  AI_COPILOT_REQUIRED_PERMISSIONS,
  type AiCopilotDraftLine,
  type Permission,
} from '@repo/contracts';

import { AI_COPILOT_ERROR_MESSAGES } from './constants';
import type { AiCopilotFailure } from './types';

/** A request or its answer belonged to a visit or scope that is no longer the live one, so it was dropped. */
export class AiCopilotRetiredError extends Error {
  /** Creates the error with a fixed message; nothing from the dropped request is carried along. */
  constructor() {
    super('The assistant request is no longer current.');
    this.name = 'AiCopilotRetiredError';
  }
}

/** The device is offline, so nothing was requested; a request is never queued to run when it comes back. */
export class AiCopilotOfflineError extends Error {
  /** Creates the error with a fixed message; nothing from the request is carried along. */
  constructor() {
    super('The assistant request was not sent because the device is offline.');
    this.name = 'AiCopilotOfflineError';
  }
}

const clientIds = new WeakMap<object, number>();
let nextClientId = 1;

/** Gives each API client object its own stable number, so a changed client makes a different identity everywhere. */
export function getClientIdentity(client: object): number {
  let id = clientIds.get(client);
  if (id === undefined) {
    id = nextClientId;
    nextClientId += 1;
    clientIds.set(client, id);
  }
  return id;
}

/** Reports whether the member's permissions allow requesting a draft; no request is made otherwise. */
export function canUseAiCopilot(permissions: readonly Permission[]): boolean {
  return AI_COPILOT_REQUIRED_PERMISSIONS.every((permission) => permissions.includes(permission));
}

/** Maps a failed request to fixed seller-facing text; server and provider text is never shown. */
export function describeProposalFailure(error: unknown): AiCopilotFailure {
  if (error instanceof AiCopilotRetiredError) {
    return { message: AI_COPILOT_ERROR_MESSAGES.RETIRED, retryable: true };
  }
  if (error instanceof AiCopilotOfflineError) {
    return { message: AI_COPILOT_ERROR_MESSAGES.OFFLINE, retryable: true };
  }
  if (error instanceof AiProposalScopeError) {
    return { message: AI_COPILOT_ERROR_MESSAGES.SCOPE, retryable: true };
  }
  if (error instanceof ApiError) {
    switch (error.status) {
      case 503:
        return { message: AI_COPILOT_ERROR_MESSAGES.NOT_CONFIGURED, retryable: false };
      case 401:
      case 403:
        return { message: AI_COPILOT_ERROR_MESSAGES.NO_ACCESS, retryable: false };
      case 404:
        return { message: AI_COPILOT_ERROR_MESSAGES.GONE, retryable: false };
      case 422:
        return { message: AI_COPILOT_ERROR_MESSAGES.NO_MESSAGES, retryable: false };
      case 429:
        return { message: AI_COPILOT_ERROR_MESSAGES.RATE_LIMITED, retryable: true };
    }
  }
  return { message: AI_COPILOT_ERROR_MESSAGES.GENERIC, retryable: true };
}

/** Displays integer minor units as the currency returned by the server. */
export function formatDraftMoney(currency: string, minor: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100);
}

/** Sums the draft lines, or returns null when the lines mix currencies and a single total would mislead. */
export function sumDraftLines(
  lines: readonly AiCopilotDraftLine[]
): { currency: string; totalMinor: number } | null {
  const currency = lines[0]?.currency;
  if (!currency || lines.some((line) => line.currency !== currency)) {
    return null;
  }
  return {
    currency,
    totalMinor: lines.reduce((sum, line) => sum + line.unitPriceMinor * line.quantity, 0),
  };
}

/** Names a line's product with its variant when it has one. */
export function describeDraftLine(line: AiCopilotDraftLine): string {
  return line.variantLabel ? `${line.productName} (${line.variantLabel})` : line.productName;
}

/** Builds the plain-text summary a seller can copy from a draft order; it states that nothing was created. */
export function buildDraftSummaryText(lines: readonly AiCopilotDraftLine[]): string {
  const rows = lines.map(
    (line) =>
      `${line.quantity} x ${describeDraftLine(line)} at ${formatDraftMoney(line.currency, line.unitPriceMinor)}`
  );
  const total = sumDraftLines(lines);
  return [
    'Draft order (not created):',
    ...rows,
    ...(total ? [`Total: ${formatDraftMoney(total.currency, total.totalMinor)}`] : []),
  ].join('\n');
}
