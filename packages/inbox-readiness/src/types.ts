import type { Permission, ReceiptHealth } from '@repo/contracts';

/**
 * Who is looking, and under which exact authorization: the user and their session, the API client the
 * app is currently using, the workspace, the role and what that member may do there. Any change of
 * one of them starts a new visit, so nothing read under the old one can be shown or acted on.
 */
export type ReadinessScope = {
  userId: string;
  sessionId: string;
  /** Bumped by the app whenever its API client is replaced; a new client is a new identity. */
  clientRevision: number;
  workspaceId: string;
  memberId: string;
  role: string;
  permissions: readonly Permission[];
};

/** Reads one workspace's readiness snapshot; the app binds this to the API so the screen never sees transport. */
export type ReceiptHealthLoader = (signal?: AbortSignal) => Promise<ReceiptHealth>;

export type ReadinessErrorKind =
  'unauthorized' | 'forbidden' | 'notFound' | 'mismatch' | 'network' | 'unknown';

/** A failed read in plain words; `isAccessLost` means retrying will not help. */
export type ReadinessErrorView = {
  kind: ReadinessErrorKind;
  message: string;
  isAccessLost: boolean;
};
