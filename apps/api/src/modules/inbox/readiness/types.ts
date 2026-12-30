import type { ReceiptHealth } from '@repo/contracts';

/** Presence of server configuration, as booleans only; no value ever leaves the process. */
export type ReadinessConfig = {
  webhookVerifyTokenSet: boolean;
  appSecretSet: boolean;
  secretsKeySet: boolean;
  receiveLoopEnabled: boolean;
};

/** The validated actor a snapshot is bound to: user, member and workspace all come from the session, never the client. */
export type ReadinessActor = { userId: string; memberId: string; workspaceId: string };

/** Reads one workspace's readiness snapshot for the bound actor, re-checking the actor inside the read. */
export type ReceiptHealthReader = (actor: ReadinessActor) => Promise<ReceiptHealth>;
