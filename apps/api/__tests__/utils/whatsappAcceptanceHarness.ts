import { randomBytes, randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import { inboxChannelCredentials, workspaceMembers, type Database } from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';

// Test-only reach into the client package's source, as the other acceptance harnesses do: apps/api does not
// depend on @repo/api-client. Only wrapper modules are imported, never the package index (it pulls in React).
import { createApiClient } from '../../../../packages/api-client/src/client';
import { createInboxRoutes } from '../../src/modules/inbox/routes';
import { credentialContext } from '../../src/modules/inbox/loops/outboxSender';
import { createOutbound } from '../../src/modules/inbox/outbound';
import { createReceiptHealthRoutes, readReceiptHealth } from '../../src/modules/inbox/readiness';
import type { ReadinessConfig } from '../../src/modules/inbox/readiness';
import type {
  ChannelCredentialWriter,
  WhatsAppConnectGateway,
} from '../../src/modules/integrations/metaNative/whatsapp/connect';
import type { Transaction } from '../../src/modules/integrations/metaNative/whatsapp/connect/types';
import { createSecretBox, createSecretKeyring } from '../../src/secrets';
import { metaWebhook } from '../../src/webhooks/metaWebhook';
import { createConnectApp, TEST_WEB_URL, USER_HEADER } from './whatsappConnectFixtures';
import { PROVIDER } from './webhookFixtures';

export const ACCEPTANCE_BASE_URL = 'http://whatsapp-acceptance.test';
export const ACCEPTANCE_SESSION_COOKIE = 'sd_acceptance_session';
export const ACCEPTANCE_KEY_ID = 'acceptance-key';
export const ACCEPTANCE_TRUSTED_SETUP_ORIGIN = TEST_WEB_URL;

/** Every local readiness input is present, so a snapshot differs only by what the test did. */
export const READY_CONFIG: ReadinessConfig = {
  webhookVerifyTokenSet: true,
  appSecretSet: true,
  secretsKeySet: true,
  receiveLoopEnabled: true,
};

/** The session user, member and workspace one fixture actor signs in as. */
export type AcceptanceActor = { workspaceId: string; userId: string; memberId: string };

/** One request as the real client sent it, recorded before the route saw it. */
export type AcceptanceRequest = {
  method: string;
  path: string;
  cookie: string | null;
  credentials: RequestCredentials | undefined;
};

type TransportMode = 'normal' | 'offline' | 'lose_response';

/** A membership the session claims no matter what the database says, to prove the send path re-checks it. */
export type ClaimedMembership = { memberId: string; role: WorkspaceRole };

/**
 * Writes the channel access token encrypted under the same context the outbox sender decrypts with, so a connect
 * that completed can be followed by a real send. It records only what the connect flow handed it.
 */
export function createEncryptingCredentialWriter(secrets: ReturnType<typeof createSecretBox>) {
  const writes: { workspaceId: string; channelId: string; accessToken: string }[] = [];
  const writer: ChannelCredentialWriter = {
    async write(tx: Transaction, { workspaceId, channelId, accessToken, tokenExpiresAt }) {
      writes.push({ workspaceId, channelId, accessToken });
      const [existing] = await tx
        .select({ id: inboxChannelCredentials.id })
        .from(inboxChannelCredentials)
        .where(
          and(
            eq(inboxChannelCredentials.workspaceId, workspaceId),
            eq(inboxChannelCredentials.channelId, channelId)
          )
        );
      const id = existing?.id ?? randomUUID();
      const accessTokenEnc = secrets.encrypt(accessToken, credentialContext(workspaceId, id));
      if (existing) {
        await tx
          .update(inboxChannelCredentials)
          .set({ accessTokenEnc, keyId: ACCEPTANCE_KEY_ID, tokenExpiresAt, updatedAt: new Date() })
          .where(eq(inboxChannelCredentials.id, id));
        return;
      }
      await tx.insert(inboxChannelCredentials).values({
        id,
        workspaceId,
        channelId,
        keyId: ACCEPTANCE_KEY_ID,
        accessTokenEnc,
        tokenExpiresAt,
      });
    },
  };
  return { writer, writes };
}

/**
 * Composes the current merged routes over a real database: connect, signed Meta webhook receiver, setup readiness and the
 * inbox, in the order the API mounts them. Sessions come from a cookie the real client attaches, membership from the
 * database unless a test claims one, and the provider is whatever gateway and send function the test passes in.
 */
export function createAcceptanceWorld({
  db,
  gateway,
  providerSends = true,
}: {
  db: Database;
  gateway: WhatsAppConnectGateway;
  providerSends?: boolean;
}) {
  const secrets = createSecretBox(
    createSecretKeyring({
      encryptionKey: randomBytes(32).toString('base64'),
      keyId: ACCEPTANCE_KEY_ID,
    })
  );
  const { writer, writes } = createEncryptingCredentialWriter(secrets);
  const claims = new Map<string, ClaimedMembership>();

  /** Resolves a session from the user header the in-process transport derives from the cookie. */
  const getSessionUser = async (headers: Headers) => {
    const id = headers.get(USER_HEADER);
    return id ? { id, name: 'Seller', role: 'user' } : null;
  };
  /** Finds the active membership in the database, unless a test made the session claim a stale one. */
  const findMembership = async (workspaceId: string, userId: string) => {
    const claimed = claims.get(`${workspaceId}:${userId}`);
    if (claimed) return claimed;
    const [row] = await db
      .select({ memberId: workspaceMembers.id, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          isNull(workspaceMembers.removedAt)
        )
      );
    return row ? { memberId: row.memberId, role: row.role as WorkspaceRole } : null;
  };

  const inbox = createInboxRoutes({
    db,
    outbound: createOutbound(providerSends),
    getSessionUser,
    findMembership,
  });
  const health = createReceiptHealthRoutes({
    getSessionUser,
    findMembership,
    readReceiptHealth: (actor) => readReceiptHealth(db, actor, READY_CONFIG),
  });
  const mountLast = new Hono()
    .route('/webhooks/meta', metaWebhook({ db, provider: PROVIDER }))
    .route('/', health)
    .route('/', inbox);
  const app = createConnectApp({ db, gateway, credentials: writer, mountLast });
  const mode: { current: TransportMode } = { current: 'normal' };

  /** Builds the in-process transport, and the real API client and connect options bound to it, for one actor or nobody. */
  function clientFor(actor: AcceptanceActor | null) {
    const requests: AcceptanceRequest[] = [];
    const getCookie = () => (actor ? `${ACCEPTANCE_SESSION_COOKIE}=${actor.userId}` : null);
    /** Sends each request the real client built into the app in process; offline never reaches the server, a lost response does. */
    const transport: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const cookie = request.headers.get('cookie');
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        cookie,
        credentials: init?.credentials,
      });
      if (mode.current === 'offline') throw new TypeError('synthetic network down');
      const headers = new Headers(request.headers);
      const userId = cookie
        ?.split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${ACCEPTANCE_SESSION_COOKIE}=`))
        ?.slice(ACCEPTANCE_SESSION_COOKIE.length + 1);
      if (userId) headers.set(USER_HEADER, userId);
      const response = await app.fetch(new Request(request, { headers }));
      if (mode.current === 'lose_response') throw new TypeError('synthetic response lost');
      return response;
    };
    const auth = { usesBrowserCookies: false, getCookie } as const;
    return {
      requests,
      transport,
      apiClient: createApiClient(ACCEPTANCE_BASE_URL, { fetch: transport, auth }),
      connectOptions: {
        baseUrl: ACCEPTANCE_BASE_URL,
        fetch: transport,
        auth,
        trustedSetupOrigin: ACCEPTANCE_TRUSTED_SETUP_ORIGIN,
      },
    };
  }

  return {
    app,
    secrets,
    writes,
    clientFor,
    /** Makes the session of this actor keep claiming a membership whatever the database now says. */
    claimMembership(actor: AcceptanceActor, claim: ClaimedMembership) {
      claims.set(`${actor.workspaceId}:${actor.userId}`, claim);
    },
    /** Switches the transport: offline never reaches the server; lose_response delivers the request but drops its answer. */
    setTransportMode(next: TransportMode) {
      mode.current = next;
    },
  };
}

export type AcceptanceWorld = ReturnType<typeof createAcceptanceWorld>;
