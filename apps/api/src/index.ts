import { readBusinessSettings } from './modules/businessSettings/readBusinessSettings';
import { createBusinessSettingsRoutes } from './modules/businessSettings/routes';
import { updateBusinessSettings } from './modules/businessSettings/updateBusinessSettings';
import { createAdmissionBudget } from './modules/inbox/admissionBudget';
import { createOutbound } from './modules/inbox/outbound';
import { createInboxLinkedCustomerRoutes } from './modules/inbox/customerPanel/routes';
import { readLinkedCustomer } from './modules/inbox/customerPanel/readLinkedCustomer';
import { createInboxRoutes } from './modules/inbox/routes';
import { createTemplateChooserRoutes } from './modules/inbox/templateChooser/routes';
import { createQuickReplyReadRoutes } from './modules/quickReplies/routes';
import { createInventoryRoutes, readStockHistory } from './modules/inventory';
import { cancelOrder } from './modules/orders/cancelOrder';
import { confirmOrder } from './modules/orders/confirmOrder';
import { createManualOrder } from './modules/orders/createOrder';
import {
  deliverOrder,
  packOrder,
  processOrder,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
} from './modules/orders/fulfilOrder';
import { createActorBoundInvoiceDraftRoutes } from './modules/orders/invoiceDraftRoutes';
import { getOrder, listOrders } from './modules/orders/readOrders';
import { restockReturn } from './modules/orders/restockReturn';
import {
  approveReturn,
  closeReturn,
  receiveReturn,
  rejectReturn,
  requestReturn,
} from './modules/orders/returnOrder';
import { getCustomerDirectoryDetail, listCustomerDirectory } from './modules/customers/directory';
import { createCustomerFeaturesRoutes } from './modules/customers/customerFeaturesRoutes';
import { createCustomerDirectoryRoutes } from './modules/customers/routes';
import { createOrderCustomerRoutes } from './modules/orderCustomers/routes';
import { searchOrderCustomers } from './modules/orderCustomers/searchCustomers';
import { createOrderRoutes } from './modules/orders/routes';
import { adjustStock } from './modules/productManagement/adjustStock';
import { createProduct } from './modules/productManagement/createProduct';
import { catalogWritePolicy } from './modules/productManagement/policy';
import { createProductRoutes } from './modules/products/routes';
import { createCustomerPrivacyRoutes, readCustomerErasureImpact } from './modules/customerPrivacy';
import { createPaymentHistoryActorCapture } from './modules/orderPayments/capturePaymentHistoryActor';
import { readPaymentHistory } from './modules/orderPayments/readPaymentHistory';
import { recordLedgerEntry } from './modules/orderPayments/recordLedgerEntry';
import { createAiAgentRoutes } from './modules/aiAgent/routes';
import { createAgentConversationAccess } from './modules/aiAgent/repository';
import { createOrderPaymentRoutes } from './modules/orderPayments/routes';
import { changeMemberRole } from './modules/workspaceMembers/changeMemberRole';
import { readMemberRoster } from './modules/workspaceMembers/readMemberRoster';
import { removeMember } from './modules/workspaceMembers/removeMember';
import { createWorkspaceMemberRoutes } from './modules/workspaceMembers/routes';
import { readReturnPosition } from './modules/orderReturns/readReturnPosition';
import { createOrderReturnRoutes } from './modules/orderReturns/routes';
import { metaNative } from './modules/integrations/metaNative/metaWebhookVerifier';
import { startDrain } from './modules/inbox/loops/webhookDrain';
import { createInboxLoops } from './modules/inbox/loops/inboxLoops';
import {
  createActorBoundReceiptHealthRoutes,
  createReceiptHealthRoutes,
  readReceiptHealth,
  readinessConfigFromEnv,
} from './modules/inbox/readiness';
import { startOutboxSender } from './modules/inbox/loops/outboxSender';
import {
  GRAPH_CHANNEL_LIMIT_PER_MINUTE,
  GRAPH_TIMEOUT_MS,
  GRAPH_WORKSPACE_LIMIT_PER_MINUTE,
} from './modules/inbox/constants';
import { graphClient } from './modules/integrations/metaNative/metaGraphClient';
import { whatsappSendMessage } from './modules/integrations/metaNative/whatsapp/whatsappSendMessage';
import { createSecretBoxFromEnv } from './secrets';
import { createDatabase } from '@repo/database';
import Redis from 'ioredis';

import { createApp } from './app';
import { parseEnv } from './env';
import {
  isCatalogWritesEnabled,
  isManualOrderCreateEnabled,
  isStockAdjustEnabled,
  isOrderCreateEnabled,
  isOutboundSenderEnabled,
  parseCorsOrigins,
} from './env/utils';
import { createAuthHandler } from './modules/auth/authHandler';
import { createSessionUserReader, withAuthClientIp } from './modules/auth/utils';
import { initializeMail } from './modules/mail';
import { createWorkspaceRoutes } from './modules/workspaces/routes';
import { isManualOrderCreateOpen } from './modules/workspaces/writeCapabilities';
import { createWorkspacesDependencies } from './modules/workspaces/utils';
import { createRateLimiter } from './rateLimit/utils';
import { createShutdown } from './shutdown';
import { metaWebhook } from './webhooks/metaWebhook';
import type { BunRequestServer } from './types';

// Keep the Bun runtime surface local to the server entry point.
declare const Bun: {
  serve(options: {
    port: number;
    fetch(request: Request, server: BunRequestServer): Response | Promise<Response>;
  }): { stop(): Promise<void> };
};

const env = parseEnv(process.env);
initializeMail(
  env.MAILEROO_SENDING_KEY && env.MAIL_FROM_EMAIL
    ? {
        sendingKey: env.MAILEROO_SENDING_KEY,
        fromEmail: env.MAIL_FROM_EMAIL,
        fromName: env.MAIL_FROM_NAME,
      }
    : undefined
);
const { db, close } = createDatabase(env.DATABASE_URL);
const corsOrigins = parseCorsOrigins(env.CORS_ORIGIN);
const redis = new Redis(env.REDIS_URL, {
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  commandTimeout: 1000,
  connectTimeout: 3000,
});
const rateLimiter = createRateLimiter(redis, env.REDIS_RATE_LIMIT_PREFIX);
const { authRouter, getSession } = createAuthHandler({ db, env, corsOrigins, rateLimiter });
const workspaceDependencies = createWorkspacesDependencies(
  db,
  createSessionUserReader(getSession, { requireVerifiedEmail: false })
);
// One snapshot of the parsed, default-off runtime gates is shared by the read signal and all existing write routers.
const writeGates = {
  orderCreateEnabled: isOrderCreateEnabled(env),
  manualOrderCreateEnabled: isManualOrderCreateEnabled(env),
  catalogWritesEnabled: isCatalogWritesEnabled(env),
  stockAdjustEnabled: isStockAdjustEnabled(env),
};
const workspaceRoutes = createWorkspaceRoutes({ ...workspaceDependencies, writeGates });
// The sender runs only when explicitly enabled; build it before serving so a misconfigured one
// stops startup. The receive drain follows INBOX_LOOPS_ENABLED alone.
const senderDeps = isOutboundSenderEnabled(env)
  ? {
      db,
      secrets: createSecretBoxFromEnv(env),
      provider: whatsappSendMessage(
        graphClient(env, {
          redis,
          request: fetch,
          workspaceLimit: GRAPH_WORKSPACE_LIMIT_PER_MINUTE,
          channelLimit: GRAPH_CHANNEL_LIMIT_PER_MINUTE,
          timeoutMs: GRAPH_TIMEOUT_MS,
        })
      ),
      leaseSeconds: env.INBOX_OUTBOX_STALE_AFTER_SECONDS,
    }
  : undefined;
const loops = createInboxLoops({
  loopsEnabled: env.INBOX_LOOPS_ENABLED,
  startDrain: () => startDrain(db),
  senderDeps,
  startSender: startOutboxSender,
});
const inboxLinkedCustomerRoutes = createInboxLinkedCustomerRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  getSession,
  readSummary: (request) => readLinkedCustomer(db, request),
});
const inboxRoutes = createInboxRoutes({
  db,
  // Provider sends are accepted only when a sender runs; otherwise they would queue unseen.
  outbound: createOutbound(
    loops.providerSends,
    createAdmissionBudget({
      redis,
      namespace: env.REDIS_RATE_LIMIT_PREFIX,
      memberLimit: env.INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE,
      workspaceLimit: env.INBOX_SEND_LIMIT_PER_WORKSPACE_PER_MINUTE,
    })
  ),
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
});
const templateChooserRoutes = createTemplateChooserRoutes({
  db,
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
});
// Saved quick replies are read-only and use the existing inbox.read grant; the exact signed
// actor is rechecked before any private text is returned. No provider, send or CRUD is mounted.
const quickReplyReadRoutes = createQuickReplyReadRoutes({
  db,
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  getSession,
});
// Setup readiness reads presence flags only; it never receives a secret value or calls Meta.
const receiptHealthRoutes = createReceiptHealthRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readReceiptHealth: (actor) => readReceiptHealth(db, actor, readinessConfigFromEnv(env)),
});
// Actor-bound readiness uses the same aggregate reader and permission; POST is read-only.
const actorBoundReceiptHealthRoutes = createActorBoundReceiptHealthRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readReceiptHealth: (actor) => readReceiptHealth(db, actor, readinessConfigFromEnv(env)),
});
const orderCustomerRoutes = createOrderCustomerRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  searchCustomers: (request) => searchOrderCustomers(db, request),
  // The picker only serves manual creation, so it follows the same two gates as the endpoint.
  createEnabled: isManualOrderCreateOpen(writeGates),
});
// Read-only and gated only by the existing inbox.read permission, so it needs no feature flag.
const customerDirectoryRoutes = createCustomerDirectoryRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  listCustomers: (request) => listCustomerDirectory(db, request),
  readCustomer: (request) => getCustomerDirectoryDetail(db, request),
});
// Profile, assigned tags and notes use the real actor-bound read routes; all changes stay disabled.
const customerFeaturesRoutes = createCustomerFeaturesRoutes({
  db,
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  writesEnabled: false,
});
const orderRoutes = createOrderRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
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
});
// Internal unissued invoice draft only: the route uses orders.read and revalidates the exact original actor.
const invoiceDraftRoutes = createActorBoundInvoiceDraftRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readOrder: (request) => getOrder(db, request),
});
const productRoutes = createProductRoutes({
  db,
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  createProduct: (request) => createProduct(db, request, catalogWritePolicy),
  adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
  createEnabled: writeGates.catalogWritesEnabled,
  stockAdjustEnabled: writeGates.stockAdjustEnabled,
});
// Payments and refunds share the order-write gate (ORDERS_CREATE_ENABLED), which is off by default.
const orderPaymentRoutes = createOrderPaymentRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  recordLedgerEntry: (request) => recordLedgerEntry(db, request),
  readPaymentHistory: (request) => readPaymentHistory(db, request),
  captureHistoryActor: createPaymentHistoryActorCapture(db, getSession),
  writesEnabled: writeGates.orderCreateEnabled,
});
// Read-only stock movement history; it has no write path, so it needs no gate.
const inventoryRoutes = createInventoryRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readStockHistory: (request) => readStockHistory(db, request),
});
// Member administration writes stay off: no rollout flag exists yet, so they answer 503 until a gate is decided.
const workspaceMemberRoutes = createWorkspaceMemberRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readMemberRoster: (request) => readMemberRoster(db, request),
  changeMemberRole: (request) => changeMemberRole(db, request),
  removeMember: (request) => removeMember(db, request),
  writesEnabled: false,
});
// The return and restock position is a read; it writes nothing and needs no write gate.
const orderReturnRoutes = createOrderReturnRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readReturnPosition: (request) => readReturnPosition(db, request),
});
// The copilot is draft-only and has no approved provider yet, so `agent` stays null and the route answers 503.
const aiAgentRoutes = createAiAgentRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  conversationAccess: createAgentConversationAccess(db),
  agent: null,
});
// Read-only: a counts-only erasure impact preview. It has no write gate because it writes nothing.
const customerPrivacyRoutes = createCustomerPrivacyRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readErasureImpact: (request) => readCustomerErasureImpact(db, request),
});
// Business settings need only the `workspace.settings` permission; no rollout gate is added or changed.
const businessSettingsRoutes = createBusinessSettingsRoutes({
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
  readBusinessSettings: (workspaceId) => readBusinessSettings(db, workspaceId),
  updateBusinessSettings: (command) => updateBusinessSettings(db, command),
});
const app = createApp({
  webhookRoutes: metaWebhook({
    db,
    provider: metaNative(env),
    maxBytes: env.INBOX_WEBHOOK_MAX_BYTES,
  }),
  corsOrigins,
  authHandler: authRouter,
  inboxRoutes,
  inboxLinkedCustomerRoutes,
  templateChooserRoutes,
  quickReplyReadRoutes,
  receiptHealthRoutes,
  actorBoundReceiptHealthRoutes,
  productRoutes,
  workspaceRoutes,
  businessSettingsRoutes,
  orderRoutes,
  invoiceDraftRoutes,
  orderCustomerRoutes,
  customerDirectoryRoutes,
  customerFeaturesRoutes,
  orderPaymentRoutes,
  customerPrivacyRoutes,
  workspaceMemberRoutes,
  inventoryRoutes,
  orderReturnRoutes,
  aiAgentRoutes,
});

const server = Bun.serve({
  port: env.API_PORT,
  /** Adds the trusted connection address before dispatching the request. */
  fetch(request: Request, server: BunRequestServer) {
    const proxyHeader = env.AUTH_TRUSTED_PROXY_IP_HEADER;
    const address = proxyHeader
      ? (request.headers.get(proxyHeader) ?? undefined)
      : server.requestIP(request)?.address;
    return app.fetch(withAuthClientIp(request, address));
  },
});

const stopLoops = loops.start();
if (stopLoops) {
  const shutdown = createShutdown(
    () => server.stop(),
    stopLoops,
    async () => {
      redis.disconnect();
      await close();
    }
  );
  // Wait for HTTP and the current receipt before exiting on either signal.
  const terminate = () => {
    void shutdown().then(
      () => process.exit(0),
      () => process.exit(1)
    );
  };
  process.on('SIGTERM', terminate);
  process.on('SIGINT', terminate);
}
