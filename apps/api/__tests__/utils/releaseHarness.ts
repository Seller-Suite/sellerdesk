import { fixturePaymentHistoryActor } from './paymentHistoryActorFixture';
import {
  auditEvents,
  catalogOptionNames,
  catalogOptionValues,
  catalogVariantDetails,
  catalogVariantOptions,
  inboxConversations,
  orderCounters,
  orderItems,
  orderPaymentEntries,
  orders,
  productCreateRequests,
  productVariants,
  products,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { asc } from 'drizzle-orm';
import { Hono } from 'hono';

// Test-only reach into the client package's individual wrapper modules, the same documented exception as
// apiClientHarness.ts: apps/api must not depend on @repo/api-client (that would make the workspace graph cyclic).
// Only wrapper modules are imported, never the package index (which pulls in React).
import { createApiClient, type ApiClient } from '../../../../packages/api-client/src/client';
import {
  createInboxAssignmentClient,
  type InboxAssignmentClient,
} from '../../../../packages/api-client/src/inboxAssignment';
import { createApp } from '../../src/app';
import { createBusinessSettingsRoutes } from '../../src/modules/businessSettings/routes';
import { readBusinessSettings } from '../../src/modules/businessSettings/readBusinessSettings';
import { updateBusinessSettings } from '../../src/modules/businessSettings/updateBusinessSettings';
import {
  getCustomerDirectoryDetail,
  listCustomerDirectory,
} from '../../src/modules/customers/directory';
import { createCustomerDirectoryRoutes } from '../../src/modules/customers/routes';
import {
  createCustomerPrivacyRoutes,
  readCustomerErasureImpact,
} from '../../src/modules/customerPrivacy';
import { createInboxAssignmentRoutes } from '../../src/modules/inboxAssignment/routes';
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
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments/routes';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductRoutes } from '../../src/modules/products/routes';
import { changeMemberRole } from '../../src/modules/workspaceMembers/changeMemberRole';
import { readMemberRoster } from '../../src/modules/workspaceMembers/readMemberRoster';
import { removeMember } from '../../src/modules/workspaceMembers/removeMember';
import { createWorkspaceMemberRoutes } from '../../src/modules/workspaceMembers/routes';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import {
  isManualOrderCreateOpen,
  type WorkspaceWriteGates,
} from '../../src/modules/workspaces/writeCapabilities';
import type { CatalogActor } from './productFixtures';

/** The synthetic origin the in-process transport pretends to call; no socket is ever opened. */
export const RELEASE_BASE_URL = 'http://release-regression.test';

/** The stand-in session cookie name: the only part of Better Auth this harness replaces. */
export const RELEASE_SESSION_COOKIE = 'sd_release_session';

/**
 * The independent write gates as the production entry point reads them. The order, catalog and stock gates must be
 * chosen explicitly; `manualOrderCreateEnabled` is the separate manual order create gate and, like production, is
 * false unless a test names it, so no fixture opens manual creation by accident.
 */
export type ReleaseGates = Omit<WorkspaceWriteGates, 'manualOrderCreateEnabled'> & {
  manualOrderCreateEnabled?: boolean;
};

/** Every shared gate open; manual order creation stays closed (the secure default). */
export const GATES_OPEN: ReleaseGates = {
  orderCreateEnabled: true,
  catalogWritesEnabled: true,
  stockAdjustEnabled: true,
};

/** Every shared gate open and manual order creation explicitly open: only for cases that positively create orders. */
export const GATES_OPEN_MANUAL: ReleaseGates = { ...GATES_OPEN, manualOrderCreateEnabled: true };

/** Every gate closed. */
export const GATES_CLOSED: ReleaseGates = {
  orderCreateEnabled: false,
  manualOrderCreateEnabled: false,
  catalogWritesEnabled: false,
  stockAdjustEnabled: false,
};

/** The typed clients one signed-in actor (or nobody) uses against the in-process API. */
export type ReleaseSide = {
  client: ApiClient;
  assignmentClient: InboxAssignmentClient;
};

/**
 * Composes the production wiring over the given database (real routes, services and membership lookup, the member
 * roster with administration writes off as in production) with a session read from the stand-in cookie. The
 * conversation assignment routes are merged and tested but not mounted by index.ts, so they are mounted beside the
 * application here, as that module's own comment directs.
 */
export function composeReleaseApp(db: Database, gates: ReleaseGates) {
  const writeGates: WorkspaceWriteGates = {
    ...gates,
    manualOrderCreateEnabled: gates.manualOrderCreateEnabled === true,
  };
  const dependencies = createWorkspacesDependencies(db, async (headers: Headers) => {
    const cookie = headers.get('cookie') ?? '';
    const match = cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${RELEASE_SESSION_COOKIE}=`));
    const userId = match?.slice(RELEASE_SESSION_COOKIE.length + 1);
    return userId ? { id: userId, name: 'TEST-ONLY Member', role: 'user' } : null;
  });
  const { getSessionUser, findMembership } = dependencies;
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    workspaceRoutes: createWorkspaceRoutes({ ...dependencies, writeGates }),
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
      // The picker only serves manual creation, so it follows the same two gates as the endpoint.
      createEnabled: isManualOrderCreateOpen(writeGates),
    }),
    customerDirectoryRoutes: createCustomerDirectoryRoutes({
      getSessionUser,
      findMembership,
      listCustomers: (request) => listCustomerDirectory(db, request),
      readCustomer: (request) => getCustomerDirectoryDetail(db, request),
    }),
    customerPrivacyRoutes: createCustomerPrivacyRoutes({
      getSessionUser,
      findMembership,
      readErasureImpact: (request) => readCustomerErasureImpact(db, request),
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
    workspaceMemberRoutes: createWorkspaceMemberRoutes({
      getSessionUser,
      findMembership,
      readMemberRoster: (request) => readMemberRoster(db, request),
      changeMemberRole: (request) => changeMemberRole(db, request),
      removeMember: (request) => removeMember(db, request),
      writesEnabled: false,
    }),
    inventoryRoutes: createInventoryRoutes({
      getSessionUser,
      findMembership,
      readStockHistory: (request) => readStockHistory(db, request),
    }),
  });
  return new Hono()
    .route('/', app)
    .route('/', createInboxAssignmentRoutes({ db, getSessionUser, findMembership }));
}

/** Builds the in-process API for one gate set and a factory of real typed clients bound to it. */
export function createReleaseHarness(db: Database, gates: ReleaseGates) {
  const app = composeReleaseApp(db, gates);

  /** Builds both real typed clients for one actor (or nobody), using the native cookie transport and an in-process fetch. */
  function sideFor(actor: CatalogActor | null): ReleaseSide {
    // Sends each request the real client built into the app in process; no network is involved.
    const sendInProcess: typeof fetch = async (input, init) => app.fetch(new Request(input, init));
    const options = {
      fetch: sendInProcess,
      auth: {
        usesBrowserCookies: false,
        getCookie: () => (actor ? `${RELEASE_SESSION_COOKIE}=${actor.userId}` : null),
      },
    };
    return {
      client: createApiClient(RELEASE_BASE_URL, options),
      assignmentClient: createInboxAssignmentClient(RELEASE_BASE_URL, options),
    };
  }

  return { app, sideFor };
}

/** Every table the supported write routes (and the staged assignment route) may touch, in a stable order, so a refused or rolled-back call can be shown to have written nothing. */
export async function snapshotRelease(db: Database) {
  return {
    workspaces: await db.select().from(workspaces).orderBy(asc(workspaces.id)),
    members: await db.select().from(workspaceMembers).orderBy(asc(workspaceMembers.id)),
    conversations: await db.select().from(inboxConversations).orderBy(asc(inboxConversations.id)),
    products: await db.select().from(products).orderBy(asc(products.id)),
    orders: await db.select().from(orders).orderBy(asc(orders.orderSequence)),
    orderCounters: await db.select().from(orderCounters).orderBy(asc(orderCounters.workspaceId)),
    items: await db.select().from(orderItems).orderBy(asc(orderItems.id)),
    variants: await db.select().from(productVariants).orderBy(asc(productVariants.id)),
    optionNames: await db.select().from(catalogOptionNames).orderBy(asc(catalogOptionNames.id)),
    optionValues: await db.select().from(catalogOptionValues).orderBy(asc(catalogOptionValues.id)),
    variantDetails: await db
      .select()
      .from(catalogVariantDetails)
      .orderBy(asc(catalogVariantDetails.variantId)),
    variantOptions: await db
      .select()
      .from(catalogVariantOptions)
      .orderBy(
        asc(catalogVariantOptions.workspaceId),
        asc(catalogVariantOptions.variantId),
        asc(catalogVariantOptions.optionNameId)
      ),
    movements: await db.select().from(stockMovements).orderBy(asc(stockMovements.id)),
    payments: await db.select().from(orderPaymentEntries).orderBy(asc(orderPaymentEntries.id)),
    productCreateKeys: await db
      .select()
      .from(productCreateRequests)
      .orderBy(asc(productCreateRequests.idempotencyKey)),
    stockAdjustmentKeys: await db
      .select()
      .from(stockAdjustmentRequests)
      .orderBy(asc(stockAdjustmentRequests.idempotencyKey)),
    audit: await db.select().from(auditEvents).orderBy(asc(auditEvents.id)),
  };
}
