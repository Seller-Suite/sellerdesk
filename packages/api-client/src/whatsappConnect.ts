import {
  CONNECT_TICKET_PATTERN,
  channelDisconnectResultSchema,
  connectAttemptStatusSchema,
  whatsappConnectCompleteResultSchema,
  whatsappConnectStartResultSchema,
  type ChannelDisconnectResult,
  type ConnectAttemptStatus,
  type WhatsappConnectCompleteInput,
  type WhatsappConnectCompleteResult,
  type WhatsappConnectStartInput,
  type WhatsappConnectStartResult,
} from '@repo/contracts';

import { createAuthenticatedFetch, type ApiAuthOptions } from './authenticatedFetch';
import { CONNECT_ATTEMPT_POLL_INTERVAL_MS, CONNECT_ATTEMPT_PENDING_STATUSES } from './constants';
import { ApiError, toApiError } from './errors';

/** Where the connect API lives and how an authenticated call proves the session; `complete` never uses the session. */
export type WhatsAppConnectClientOptions = {
  baseUrl: string;
  fetch?: typeof fetch;
  auth?: ApiAuthOptions;
};

type RequestOptions = { signal?: AbortSignal };

/** Raised when a response is well formed but does not belong to the request that was made. */
export class ConnectResponseMismatchError extends Error {
  /** Names only the kind of mismatch; no identifier or URL is included. */
  constructor(what: string) {
    super(`Unexpected connect response: ${what}.`);
    this.name = 'ConnectResponseMismatchError';
  }
}

const SETUP_PATH = '/connect/whatsapp';
const RETURN_PATH = '/connect/return';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Compares two identifiers the way UUIDs are compared: case-insensitively. */
function sameId(a: string | null, b: string) {
  return a !== null && a.toLowerCase() === b.toLowerCase();
}

// Identifiers are validated with the contract's own UUID schemas, which keeps this package free of a direct zod dependency.
const idSchema = connectAttemptStatusSchema.shape.attemptId;

/** Builds a workspace-scoped URL from validated identifiers. */
function workspaceUrl(baseUrl: string, workspaceId: string, path: string) {
  const id = idSchema.parse(workspaceId);
  return `${baseUrl.replace(/\/+$/, '')}/api/workspaces/${id}${path}`;
}

/** Picks the session-carrying fetch for authenticated calls, or the plain one when no session transport is configured. */
function sessionFetch({ fetch: base = fetch, auth }: WhatsAppConnectClientOptions) {
  return auth ? createAuthenticatedFetch(auth, base) : base;
}

/** Start also needs the one origin the setup page is served from; it is explicit configuration, never taken from a response. */
export type WhatsAppConnectStartOptions = WhatsAppConnectClientOptions & {
  /** Bare origin of the trusted setup page, for example `https://app.example`; HTTPS, or HTTP on a loopback host for local development. */
  trustedSetupOrigin: string;
};

/** Accepts only a bare HTTPS (or loopback HTTP) origin as the trusted setup origin, so a loose value cannot widen the check. */
function parseTrustedSetupOrigin(origin: string) {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('The trusted setup origin is not a valid origin.');
  }
  const safe =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  if (!safe || url.origin !== origin || !/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/.test(url.hostname)) {
    throw new Error('The trusted setup origin must be a bare HTTPS origin.');
  }
  return url.origin;
}

/** Starts an attempt as the signed-in member; the returned URL holds the ticket, was checked against the trusted setup origin, and must be opened, never logged or stored. */
export async function startWhatsAppConnect(
  options: WhatsAppConnectStartOptions,
  workspaceId: string,
  input: WhatsappConnectStartInput,
  { signal }: RequestOptions = {}
): Promise<WhatsappConnectStartResult> {
  // Rejected before any request, so a misconfiguration never reaches the server.
  const trustedOrigin = parseTrustedSetupOrigin(options.trustedSetupOrigin);
  const response = await sessionFetch(options)(
    workspaceUrl(options.baseUrl, workspaceId, '/inbox/channels/whatsapp/connect'),
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    }
  );
  if (response.status !== 201) throw await toApiError(response);
  const result = whatsappConnectStartResultSchema.parse(await response.json());
  assertSetupUrlBinding(result.setupUrl, workspaceId, trustedOrigin);
  return result;
}

/** The setup link must be the setup page of exactly the trusted origin and carry exactly this workspace and a well-formed ticket. */
function assertSetupUrlBinding(setupUrl: string, workspaceId: string, trustedOrigin: string) {
  let url: URL;
  try {
    url = new URL(setupUrl);
  } catch {
    throw new ConnectResponseMismatchError('setup link');
  }
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (
    url.origin !== trustedOrigin ||
    url.username ||
    url.password ||
    url.search ||
    url.pathname !== SETUP_PATH ||
    !CONNECT_TICKET_PATTERN.test(fragment.get('ticket') ?? '') ||
    !sameId(fragment.get('workspaceId'), workspaceId)
  ) {
    throw new ConnectResponseMismatchError('setup link');
  }
}

/** Reads one attempt for the member who started it; a 404 means the link is no longer meaningful to this caller. */
export async function getConnectAttempt(
  options: WhatsAppConnectClientOptions,
  workspaceId: string,
  attemptId: string,
  { signal }: RequestOptions = {}
): Promise<ConnectAttemptStatus> {
  const id = idSchema.parse(attemptId);
  const response = await sessionFetch(options)(
    workspaceUrl(options.baseUrl, workspaceId, `/inbox/channels/whatsapp/connect/${id}`),
    { method: 'GET', cache: 'no-store', signal }
  );
  if (response.status !== 200) throw await toApiError(response);
  const status = connectAttemptStatusSchema.parse(await response.json());
  if (!sameId(status.attemptId, id) || status.channelType !== 'whatsapp') {
    throw new Error('Unexpected connect attempt response.');
  }
  return status;
}

/** Posts the signup result with the ticket as the only credential: no cookies, no session hook and never retried. */
export async function completeWhatsAppConnect(
  { baseUrl, fetch: base = fetch }: Pick<WhatsAppConnectClientOptions, 'baseUrl' | 'fetch'>,
  workspaceId: string,
  input: WhatsappConnectCompleteInput,
  { signal }: RequestOptions = {}
): Promise<WhatsappConnectCompleteResult> {
  const response = await base(
    workspaceUrl(baseUrl, workspaceId, '/inbox/channels/whatsapp/complete'),
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal,
    }
  );
  if (response.status !== 200) throw await toApiError(response);
  const result = whatsappConnectCompleteResultSchema.parse(await response.json());
  assertReturnUrlBinding(result.returnUrl, result.attemptId, workspaceId);
  return result;
}

/** The return link must name the attempt in this result and the workspace that was asked about, on a web path or a custom scheme. */
function assertReturnUrlBinding(returnUrl: string, attemptId: string, workspaceId: string) {
  let url: URL;
  try {
    url = new URL(returnUrl);
  } catch {
    throw new ConnectResponseMismatchError('return link');
  }
  const web =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  const native =
    !web && url.protocol !== 'http:' && url.protocol !== 'javascript:' && url.protocol !== 'data:';
  const pathOk = web
    ? url.pathname === RETURN_PATH
    : `${url.host}${url.pathname}` === 'connect/return';
  if (
    !(web || native) ||
    !pathOk ||
    url.username ||
    url.password ||
    url.hash ||
    !sameId(url.searchParams.get('attemptId'), attemptId) ||
    !sameId(url.searchParams.get('workspaceId'), workspaceId)
  ) {
    throw new ConnectResponseMismatchError('return link');
  }
}

/** Disconnects a WhatsApp channel; the server keeps the channel row and deletes its credentials. It never resolves an attempt that may still be talking to the provider. */
export async function disconnectWhatsAppChannel(
  options: WhatsAppConnectClientOptions,
  workspaceId: string,
  channelId: string,
  { signal }: RequestOptions = {}
): Promise<ChannelDisconnectResult> {
  const id = idSchema.parse(channelId);
  const response = await sessionFetch(options)(
    workspaceUrl(options.baseUrl, workspaceId, `/inbox/channels/whatsapp/${id}`),
    { method: 'DELETE', cache: 'no-store', signal }
  );
  if (response.status !== 200) throw await toApiError(response);
  const result = channelDisconnectResultSchema.parse(await response.json());
  if (!sameId(result.channelId, id)) throw new ConnectResponseMismatchError('channel');
  return result;
}

/** Query key for an attempt; it carries the link's workspace id and, when given, the id of the visit that owns the polling. */
export function connectAttemptQueryKey(workspaceId: string, attemptId: string, visitId?: string) {
  return visitId === undefined
    ? (['inbox', 'connectAttempt', workspaceId, attemptId] as const)
    : (['inbox', 'connectAttempt', workspaceId, attemptId, visitId] as const);
}

/** Polling interval while the attempt can still change, or false once it is final. */
export function connectAttemptRefetchInterval(status: ConnectAttemptStatus['status'] | undefined) {
  return status === undefined || CONNECT_ATTEMPT_PENDING_STATUSES.includes(status)
    ? CONNECT_ATTEMPT_POLL_INTERVAL_MS
    : false;
}

/** Waits for the interval, or returns early when the signal aborts; the timer is always cleared. */
function waitUnlessAborted(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done);
  });
}

/** Why polling stopped: the attempt reached a final status, the visit ended, or the signed-in session ended or changed. */
export type ConnectPollEnd = 'final' | 'visit_ended' | 'auth_lost';

/**
 * Polls one attempt for one visit. Two signals govern it: `signal` belongs to the visit, and `authSignal` is the
 * app's own signal that the signed-in session ended or changed (sign-out, a different account); both are checked
 * before every request and again after every await. When either aborts, no further request starts and an answer
 * already in flight is dropped without reaching `onStatus`. A 401 also ends it as `auth_lost`, so a request that
 * cannot be authorized is never repeated. Any other error is thrown while the visit and session are still live.
 */
export async function pollConnectAttempt(
  options: WhatsAppConnectClientOptions,
  workspaceId: string,
  attemptId: string,
  {
    signal,
    authSignal,
    onStatus,
    intervalMs = CONNECT_ATTEMPT_POLL_INTERVAL_MS,
  }: {
    signal: AbortSignal;
    authSignal: AbortSignal;
    onStatus: (status: ConnectAttemptStatus) => void;
    intervalMs?: number;
  }
): Promise<ConnectPollEnd> {
  // One signal for the requests and the waits that ends with either of the two.
  const combined = new AbortController();
  const endBoth = () => combined.abort();
  signal.addEventListener('abort', endBoth);
  authSignal.addEventListener('abort', endBoth);
  if (signal.aborted || authSignal.aborted) endBoth();
  const ended = (): ConnectPollEnd | null =>
    authSignal.aborted ? 'auth_lost' : signal.aborted ? 'visit_ended' : null;
  try {
    for (;;) {
      const before = ended();
      if (before) return before;
      let status: ConnectAttemptStatus;
      try {
        status = await getConnectAttempt(options, workspaceId, attemptId, {
          signal: combined.signal,
        });
      } catch (error) {
        const after = ended();
        if (after) return after;
        if (error instanceof ApiError && error.status === 401) return 'auth_lost';
        throw error;
      }
      const after = ended();
      if (after) return after;
      onStatus(status);
      if (connectAttemptRefetchInterval(status.status) === false) return 'final';
      await waitUnlessAborted(intervalMs, combined.signal);
    }
  } finally {
    signal.removeEventListener('abort', endBoth);
    authSignal.removeEventListener('abort', endBoth);
  }
}
