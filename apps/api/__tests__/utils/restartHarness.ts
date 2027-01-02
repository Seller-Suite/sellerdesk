import { fixturePaymentHistoryActor } from './paymentHistoryActorFixture';
import { users, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

// Test-only reach into the client package's individual wrapper modules, the same documented exception as
// apiClientHarness.ts and releaseHarness.ts: apps/api must not depend on @repo/api-client (that would make the
// workspace graph cyclic). Only the client module is imported, never the package index (which pulls in React).
import { createApiClient, type ApiClient } from '../../../../packages/api-client/src/client';
import { createApp } from '../../src/app';
import { parseEnv } from '../../src/env';
import type { Env } from '../../src/env/types';
import {
  isCatalogWritesEnabled,
  isManualOrderCreateEnabled,
  isOrderCreateEnabled,
  isStockAdjustEnabled,
} from '../../src/env/utils';
import { createAgentConversationAccess } from '../../src/modules/aiAgent/repository';
import { createAiAgentRoutes } from '../../src/modules/aiAgent/routes';
import { createAdminRoutes } from '../../src/modules/auth/admin/routes';
import { createAdminUsersDependencies } from '../../src/modules/auth/admin/utils';
import { AUTH_BASE_PATH } from '../../src/modules/auth/constants';
import type { AuthSessionReader } from '../../src/modules/auth/types';
import { createSessionUserReader } from '../../src/modules/auth/utils';
import { createBusinessSettingsRoutes } from '../../src/modules/businessSettings/routes';
import { readBusinessSettings } from '../../src/modules/businessSettings/readBusinessSettings';
import { updateBusinessSettings } from '../../src/modules/businessSettings/updateBusinessSettings';
import {
  getCustomerDirectoryDetail,
  listCustomerDirectory,
} from '../../src/modules/customers/directory';
import { createCustomerDirectoryRoutes } from '../../src/modules/customers/routes';
import { readReceiptHealth } from '../../src/modules/inbox/readiness/readReceiptHealth';
import { createReceiptHealthRoutes } from '../../src/modules/inbox/readiness/routes';
import { readinessConfigFromEnv } from '../../src/modules/inbox/readiness/utils';
import { readStockHistory } from '../../src/modules/inventory/readStockHistory';
import { createInventoryRoutes } from '../../src/modules/inventory/routes';
import { createOrderCustomerRoutes } from '../../src/modules/orderCustomers/routes';
import { searchOrderCustomers } from '../../src/modules/orderCustomers/searchCustomers';
import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { createManualOrder } from '../../src/modules/orders/createOrder';
import {
  deliverOrder,
  packOrder,
  processOrder,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
} from '../../src/modules/orders/fulfilOrder';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { restockReturn } from '../../src/modules/orders/restockReturn';
import {
  approveReturn,
  closeReturn,
  receiveReturn,
  rejectReturn,
  requestReturn,
} from '../../src/modules/orders/returnOrder';
import { createOrderReturnRoutes, readReturnPosition } from '../../src/modules/orderReturns';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments/routes';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductRoutes } from '../../src/modules/products/routes';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import {
  isManualOrderCreateOpen,
  type WorkspaceWriteGates,
} from '../../src/modules/workspaces/writeCapabilities';
import type { CatalogActor } from './productFixtures';

/** The synthetic origin the in-process transport pretends to call; no socket is ever opened. */
export const RESTART_BASE_URL = 'http://restart-acceptance.test';

/** The stand-in session cookie name: the only part of Better Auth this harness replaces (the cookie to account lookup). */
export const RESTART_SESSION_COOKIE = 'sd_w42_session';

/** The smallest environment the real parser accepts; every value is synthetic and points nowhere real. */
export const REQUIRED_ENV: Record<string, string> = {
  REDIS_URL: 'redis://localhost:6379',
  DATABASE_URL: 'postgres://localhost/example',
  BETTER_AUTH_URL: 'http://localhost:3001',
  BETTER_AUTH_SECRET: 'test-only-secret-with-at-least-32-characters',
};

/** One running API process: the app built from a freshly parsed environment, and the clients bound to it. */
export type BootedProcess = {
  env: Env;
  writeGates: WorkspaceWriteGates;
  app: Hono;
  sideFor: (actor: CatalogActor | null) => ApiClient;
  /** Calls the mounted admin users route as the given account (or nobody). */
  adminUsers: (accountId: string | null, query?: string) => Promise<Response>;
  /** How many times the mounted AI route asked the real repository about a conversation. */
  conversationAccessCalls: () => number;
};

/**
 * Starts one in-process "API process" the way apps/api/src/index.ts does, over the given database: the environment goes
 * through the real parser, the gates come from the real env helpers, the session reader is the real
 * `createSessionUserReader` (verified-email rule included) over an account lookup that reads the real users table, and the
 * mounted routes are the production ones, including the admin users route and the AI route with no provider configured.
 * Throws, composing nothing, when the environment is refused. Calling it again over the same database is a restart.
 */
export function bootApi(db: Database, overrides: Record<string, string> = {}): BootedProcess {
  const env = parseEnv({ ...REQUIRED_ENV, ...overrides });

  // Stands in for Better Auth's cookie lookup only; the account's role and verified-email state come from the table.
  const getSession: AuthSessionReader = async ({ headers }) => {
    const cookie = headers.get('cookie') ?? '';
    const match = cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${RESTART_SESSION_COOKIE}=`));
    const accountId = match?.slice(RESTART_SESSION_COOKIE.length + 1);
    if (!accountId) return null;
    const [account] = await db
      .select({
        id: users.id,
        name: users.name,
        role: users.role,
        emailVerified: users.emailVerified,
      })
      .from(users)
      .where(eq(users.id, accountId));
    return account ? { user: account } : null;
  };

  const workspaceDependencies = createWorkspacesDependencies(
    db,
    createSessionUserReader(getSession, { requireVerifiedEmail: false })
  );
  const { getSessionUser, findMembership } = workspaceDependencies;
  const writeGates: WorkspaceWriteGates = {
    orderCreateEnabled: isOrderCreateEnabled(env),
    manualOrderCreateEnabled: isManualOrderCreateEnabled(env),
    catalogWritesEnabled: isCatalogWritesEnabled(env),
    stockAdjustEnabled: isStockAdjustEnabled(env),
  };

  const realConversationAccess = createAgentConversationAccess(db);
  let accessCalls = 0;
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono().route(
      '/admin',
      createAdminRoutes(createAdminUsersDependencies(db, getSession))
    ) as never,
    inboxRoutes: new Hono() as never,
    receiptHealthRoutes: createReceiptHealthRoutes({
      getSessionUser,
      findMembership,
      readReceiptHealth: (actor) => readReceiptHealth(db, actor, readinessConfigFromEnv(env)),
    }),
    workspaceRoutes: createWorkspaceRoutes({ ...workspaceDependencies, writeGates }),
    businessSettingsRoutes: createBusinessSettingsRoutes({
      getSessionUser,
      findMembership,
      readBusinessSettings: (workspaceId) => readBusinessSettings(db, workspaceId),
      updateBusinessSettings: (command) => updateBusinessSettings(db, command),
    }),
    productRoutes: createProductRoutes({
      db,
      getSessionUser,
      findMembership,
      createProduct: (request) => createProduct(db, request, catalogWritePolicy),
      adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
      createEnabled: writeGates.catalogWritesEnabled,
      stockAdjustEnabled: writeGates.stockAdjustEnabled,
    }),
    orderCustomerRoutes: createOrderCustomerRoutes({
      getSessionUser,
      findMembership,
      searchCustomers: (request) => searchOrderCustomers(db, request),
      createEnabled: isManualOrderCreateOpen(writeGates),
    }),
    customerDirectoryRoutes: createCustomerDirectoryRoutes({
      getSessionUser,
      findMembership,
      listCustomers: (request) => listCustomerDirectory(db, request),
      readCustomer: (request) => getCustomerDirectoryDetail(db, request),
    }),
    orderRoutes: createOrderRoutes({
      getSessionUser,
      findMembership,
      createOrder: (request) => createManualOrder(db, request),
      createEnabled: writeGates.orderCreateEnabled,
      manualCreateEnabled: writeGates.manualOrderCreateEnabled,
      listOrders: (request) => listOrders(db, request),
      readOrder: (request) => getOrder(db, request),
      confirmOrder: (request) => confirmOrder(db, request),
      cancelOrder: (request) => cancelOrder(db, request),
      processOrder: (request) => processOrder(db, request),
      packOrder: (request) => packOrder(db, request),
      shipOrder: (request) => shipOrder(db, request),
      deliverOrder: (request) => deliverOrder(db, request),
      unpackOrder: (request) => unpackOrder(db, request),
      returnOrderToOrigin: (request) => returnOrderToOrigin(db, request),
      requestReturn: (request) => requestReturn(db, request),
      approveReturn: (request) => approveReturn(db, request),
      rejectReturn: (request) => rejectReturn(db, request),
      receiveReturn: (request) => receiveReturn(db, request),
      closeReturn: (request) => closeReturn(db, request),
      restockReturn: (request) => restockReturn(db, request),
    }),
    orderPaymentRoutes: createOrderPaymentRoutes({
      getSessionUser,
      findMembership,
      recordLedgerEntry: (request) => recordLedgerEntry(db, request),
      readPaymentHistory: (request) => readPaymentHistory(db, request),
      captureHistoryActor: fixturePaymentHistoryActor(db, getSessionUser),
      writesEnabled: writeGates.orderCreateEnabled,
    }),
    inventoryRoutes: createInventoryRoutes({
      getSessionUser,
      findMembership,
      readStockHistory: (request) => readStockHistory(db, request),
    }),
    orderReturnRoutes: createOrderReturnRoutes({
      getSessionUser,
      findMembership,
      readReturnPosition: (request) => readReturnPosition(db, request),
    }),
    // As in index.ts: no approved provider exists, so `agent` is null and the route answers 503.
    aiAgentRoutes: createAiAgentRoutes({
      getSessionUser,
      findMembership,
      conversationAccess: async (scope) => {
        accessCalls += 1;
        return realConversationAccess(scope);
      },
      agent: null,
    }),
  });

  return {
    env,
    writeGates,
    app: app as unknown as Hono,
    sideFor: (actor) => {
      // Sends each request the real client built into the app in process; no network is involved.
      const sendInProcess: typeof fetch = async (input, init) =>
        app.fetch(new Request(input, init));
      return createApiClient(RESTART_BASE_URL, {
        fetch: sendInProcess,
        auth: {
          usesBrowserCookies: false,
          getCookie: () => (actor ? `${RESTART_SESSION_COOKIE}=${actor.userId}` : null),
        },
      });
    },
    adminUsers: (accountId, query = 'page=1') =>
      Promise.resolve(
        app.request(`${AUTH_BASE_PATH}/admin/users?${query}`, {
          headers: accountId ? { cookie: `${RESTART_SESSION_COOKIE}=${accountId}` } : {},
        })
      ),
    conversationAccessCalls: () => accessCalls,
  };
}
