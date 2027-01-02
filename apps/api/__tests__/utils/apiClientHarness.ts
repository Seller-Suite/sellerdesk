import { fixturePaymentHistoryActor } from './paymentHistoryActorFixture';
import {
  auditEvents,
  catalogOptionNames,
  catalogOptionValues,
  catalogVariantDetails,
  catalogVariantOptions,
  orderCounters,
  orderItems,
  orderPaymentEntries,
  orders,
  productCreateRequests,
  productVariants,
  products,
  stockAdjustmentRequests,
  stockMovements,
  type Database,
} from '@repo/database';
import { asc } from 'drizzle-orm';
import { Hono } from 'hono';

// Test-only reach into the client package's source: apps/api does not depend on @repo/api-client, and this
// harness must not add a dependency, a shared config change or a runtime cycle. Only individual wrapper modules
// are imported (never the package index, which pulls in React); the client's @repo/api import is type-only.
import { createApiClient, type ApiClient } from '../../../../packages/api-client/src/client';
import { createApp } from '../../src/app';
import {
  getCustomerDirectoryDetail,
  listCustomerDirectory,
} from '../../src/modules/customers/directory';
import { createCustomerDirectoryRoutes } from '../../src/modules/customers/routes';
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
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import type { CatalogActor } from './productFixtures';

/** The synthetic origin the in-process transport pretends to call; no socket is ever opened. */
export const HARNESS_BASE_URL = 'http://api-client-acceptance.test';

/** The stand-in session cookie name: the only part of Better Auth this harness replaces. */
export const HARNESS_SESSION_COOKIE = 'sd_test_session';

/**
 * The independent runtime write gates the production entry point reads from its environment. `orders`, `catalog` and
 * `stock` must be chosen explicitly; `manual` is the separate manual order create gate and stays false unless a
 * test names it, so no fixture opens manual creation by accident.
 */
export type HarnessGates = { orders: boolean; catalog: boolean; stock: boolean; manual?: boolean };

/** One request as the real client sent it, recorded after its wrappers ran and before the route saw it. */
export type RecordedRequest = {
  method: string;
  path: string;
  accept: string | null;
  cookie: string | null;
  credentials: RequestCredentials | undefined;
  idempotencyKey: string | null;
};

/** The composed in-process API plus the typed API client builder bound to it. */
export type ClientHarness = {
  app: ReturnType<typeof composeClientApp>;
  /** Builds a real @repo/api-client for one actor (or nobody), and the observations of what it sent. */
  clientFor: (actor: CatalogActor | null) => {
    client: ApiClient;
    requests: RecordedRequest[];
    unauthorizedCalls: () => number;
  };
};

/**
 * Composes the production wiring over the given database: real route factories, real services, the real
 * database-backed membership lookup and workspace routes, and a session read from the stand-in cookie only.
 */
export function composeClientApp(db: Database, gates: HarnessGates) {
  const dependencies = createWorkspacesDependencies(db, async (headers: Headers) => {
    const cookie = headers.get('cookie') ?? '';
    const match = cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${HARNESS_SESSION_COOKIE}=`));
    const userId = match?.slice(HARNESS_SESSION_COOKIE.length + 1);
    return userId ? { id: userId, name: 'TEST-ONLY Member', role: 'user' } : null;
  });
  const { getSessionUser, findMembership } = dependencies;
  return createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    workspaceRoutes: createWorkspaceRoutes({
      ...dependencies,
      writeGates: {
        orderCreateEnabled: gates.orders,
        manualOrderCreateEnabled: gates.manual === true,
        catalogWritesEnabled: gates.catalog,
        stockAdjustEnabled: gates.stock,
      },
    }),
    productRoutes: createProductRoutes({
      db,
      getSessionUser,
      findMembership,
      createProduct: (request) => createProduct(db, request, catalogWritePolicy),
      adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
      createEnabled: gates.catalog,
      stockAdjustEnabled: gates.stock,
    }),
    orderCustomerRoutes: createOrderCustomerRoutes({
      getSessionUser,
      findMembership,
      searchCustomers: (request) => searchOrderCustomers(db, request),
      createEnabled: gates.manual === true && gates.orders,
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
      createEnabled: gates.orders,
      manualCreateEnabled: gates.manual === true,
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
      writesEnabled: gates.orders,
    }),
    inventoryRoutes: createInventoryRoutes({
      getSessionUser,
      findMembership,
      readStockHistory: (request) => readStockHistory(db, request),
    }),
  });
}

/** Builds the harness for one database: the composed app and a factory of real API clients wired to it in process. */
export function createClientHarness(db: Database, gates: HarnessGates): ClientHarness {
  const app = composeClientApp(db, gates);

  /** Builds a real @repo/api-client for one actor, using its native cookie transport and an in-process fetch. */
  function clientFor(actor: CatalogActor | null) {
    const requests: RecordedRequest[] = [];
    let unauthorized = 0;

    // Sends each request the real client built into the app in process, recording what the client chose to send.
    const sendInProcess: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const headers = request.headers;
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        accept: headers.get('accept'),
        cookie: headers.get('cookie'),
        credentials: init?.credentials,
        idempotencyKey: headers.get('idempotency-key'),
      });
      return app.fetch(request);
    };

    const client = createApiClient(HARNESS_BASE_URL, {
      fetch: sendInProcess,
      auth: {
        usesBrowserCookies: false,
        getCookie: () => (actor ? `${HARNESS_SESSION_COOKIE}=${actor.userId}` : null),
        onUnauthorized: () => {
          unauthorized += 1;
        },
      },
    });
    return { client, requests, unauthorizedCalls: () => unauthorized };
  }

  return { app, clientFor };
}

/** Every table the supported write routes may touch (including order counters and the four catalog variant-detail tables), in a stable order, for proving a refused or rolled-back call wrote nothing. */
export async function snapshotWorld(db: Database) {
  return {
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
