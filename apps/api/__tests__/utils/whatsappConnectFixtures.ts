import { createHash, randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  inboxChannelCredentials,
  inboxChannels,
  users,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';

import { createWhatsAppConnectRoutes } from '../../src/modules/integrations/metaNative/whatsapp/connect';
import type {
  ChannelCredentialWriter,
  WhatsAppConnectGateway,
} from '../../src/modules/integrations/metaNative/whatsapp/connect';
import { insertBillingAccount } from './billingFixtures';

export const TEST_WEB_URL = 'https://app.sellerdesk.example';
export const TEST_APP_SCHEME = 'sellerdesk-test';
export const USER_HEADER = 'x-test-user';

/** Creates a workspace with one member of the given role and the user behind that member. */
export async function connectTenant(db: Database, role: WorkspaceRole = WorkspaceRole.OWNER) {
  const billingAccountId = await insertBillingAccount(db);
  const [workspace] = await db
    .insert(workspaces)
    .values({ billingAccountId, name: 'Connect fixture' })
    .returning();
  const member = await addMember(db, workspace!.id, role);
  return { workspaceId: workspace!.id, ...member };
}

/** Adds another active member of the given role to an existing workspace. */
export async function addMember(db: Database, workspaceId: string, role: WorkspaceRole) {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: `${token}@example.test`, name: 'Seller', username: `seller_${token}` })
    .returning();
  const [member] = await db
    .insert(workspaceMembers)
    .values({
      workspaceId,
      displayName: 'Seller',
      role,
      userId: user!.id,
      joinedAt: new Date(0),
    })
    .returning();
  return { userId: user!.id, memberId: member!.id };
}

/** A synthetic numeric Meta identifier, unique per call. */
export function syntheticMetaId() {
  return String(Math.floor(Math.random() * 9e14) + 1e14);
}

/** Records every credential write and stores only a one-way digest, as a stand-in for the credential owner's encrypted store. */
export function createRecordingCredentialWriter() {
  const writes: { workspaceId: string; channelId: string; accessToken: string }[] = [];
  const writer: ChannelCredentialWriter = {
    async write(tx, { workspaceId, channelId, accessToken, tokenExpiresAt }) {
      writes.push({ workspaceId, channelId, accessToken });
      const accessTokenEnc = `synthetic-digest:${createHash('sha256').update(accessToken).digest('hex')}`;
      await tx
        .insert(inboxChannelCredentials)
        .values({ workspaceId, channelId, accessTokenEnc, keyId: 'synthetic-test', tokenExpiresAt })
        .onConflictDoUpdate({
          target: inboxChannelCredentials.channelId,
          set: { accessTokenEnc, keyId: 'synthetic-test', tokenExpiresAt, updatedAt: new Date() },
        });
    },
  };
  return { writer, writes };
}

/** Builds the connect routes over a real database, with sessions chosen by a test header and membership read from the database. */
export function createConnectApp({
  db,
  gateway,
  credentials,
  webBaseUrl = TEST_WEB_URL,
  appScheme = TEST_APP_SCHEME,
  mountFirst,
  mountLast,
  claimedRole,
}: {
  db: Database;
  gateway: WhatsAppConnectGateway;
  credentials: ChannelCredentialWriter;
  webBaseUrl?: string;
  appScheme?: string;
  mountFirst?: Hono;
  mountLast?: Hono;
  /** When set, every session claims this role whatever the database says, to prove the service re-checks it. */
  claimedRole?: WorkspaceRole;
}) {
  const routes = createWhatsAppConnectRoutes({
    db,
    gateway,
    credentials,
    webBaseUrl,
    appScheme,
    getSessionUser: async (headers) => {
      const id = headers.get(USER_HEADER);
      return id ? { id, name: 'Seller', role: 'user' } : null;
    },
    findMembership: async (workspaceId, userId) => {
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
      return row
        ? { memberId: row.memberId, role: claimedRole ?? (row.role as WorkspaceRole) }
        : null;
    },
  });
  const app = new Hono();
  if (mountFirst) app.route('/', mountFirst);
  app.route('/', routes);
  if (mountLast) app.route('/', mountLast);
  return app;
}

/** Reads the one-time ticket from the fragment of a setup URL. */
export function ticketFromSetupUrl(setupUrl: string) {
  const fragment = new URL(setupUrl).hash.slice(1);
  return new URLSearchParams(fragment).get('ticket')!;
}

/** Inserts a disconnected WhatsApp channel that a reconnect can target. */
export async function insertDisconnectedChannel(
  db: Database,
  workspaceId: string,
  providerIdentityRef: string
) {
  const [channel] = await db
    .insert(inboxChannels)
    .values({
      workspaceId,
      type: 'whatsapp',
      providerIdentityRef,
      displayName: 'Old number',
      status: 'disconnected',
    })
    .returning();
  return channel!;
}

type GatewayStep = keyof WhatsAppConnectGateway;

/**
 * Wraps a gateway so one step stays pending until the test releases it. `reached` resolves once the step was entered,
 * so a test can change database state while the provider call is still in flight, then release or fail the step.
 */
export function createGatedGateway(inner: WhatsAppConnectGateway, pauseAt: GatewayStep) {
  let release: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  let markReached: () => void = () => undefined;
  let entered = false;
  const reached = new Promise<void>((resolve) => {
    markReached = resolve;
  });
  const gate = new Promise<void>((resolve, fail) => {
    release = resolve;
    reject = fail;
  });
  const gateway = Object.fromEntries(
    (Object.keys(inner) as GatewayStep[]).map((step) => [
      step,
      async (input: never) => {
        // Only the first entry pauses, so a later attempt can run through the same gateway.
        if (step === pauseAt && !entered) {
          entered = true;
          markReached();
          await gate;
        }
        return (inner[step] as (input: never) => Promise<unknown>)(input);
      },
    ])
  ) as unknown as WhatsAppConnectGateway;
  return { gateway, reached, release: () => release(), fail: (error: Error) => reject(error) };
}
