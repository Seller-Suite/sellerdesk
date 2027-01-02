import type { Hono } from 'hono';
import type { RequestContext } from './middleware/types';
import type { createCustomerPrivacyRoutes } from './modules/customerPrivacy/routes';
import type { createBusinessSettingsRoutes } from './modules/businessSettings/routes';
import type { createCustomerFeaturesRoutes } from './modules/customers/customerFeaturesRoutes';
import type { createCustomerDirectoryRoutes } from './modules/customers/routes';
import type { createOrderCustomerRoutes } from './modules/orderCustomers/routes';
import type { createActorBoundInvoiceDraftRoutes } from './modules/orders/invoiceDraftRoutes';
import type { createOrderRoutes } from './modules/orders/routes';
import type { createAiAgentRoutes } from './modules/aiAgent/routes';
import type { createOrderPaymentRoutes } from './modules/orderPayments/routes';
import type { createOrderReturnRoutes } from './modules/orderReturns/routes';
import type { createInboxLinkedCustomerRoutes } from './modules/inbox/customerPanel/routes';
import type { createInboxRoutes } from './modules/inbox/routes';
import type { createTemplateChooserRoutes } from './modules/inbox/templateChooser/routes';
import type { createQuickReplyReadRoutes } from './modules/quickReplies/routes';
import type {
  createActorBoundReceiptHealthRoutes,
  createReceiptHealthRoutes,
} from './modules/inbox/readiness';
import type { createInventoryRoutes } from './modules/inventory/routes';
import type { createProductRoutes } from './modules/products/routes';
import type { createApp } from './app';
import type { createAuthRouter } from './modules/auth/router';
import type { createWorkspaceRoutes } from './modules/workspaces/routes';
import type { createWorkspaceMemberRoutes } from './modules/workspaceMembers/routes';

export type AppDependencies = {
  webhookRoutes?: Hono<RequestContext>;
  corsOrigins: string[];
  authHandler: ReturnType<typeof createAuthRouter>;
  inboxRoutes: ReturnType<typeof createInboxRoutes>;
  inboxLinkedCustomerRoutes?: ReturnType<typeof createInboxLinkedCustomerRoutes>;
  templateChooserRoutes?: ReturnType<typeof createTemplateChooserRoutes>;
  quickReplyReadRoutes?: ReturnType<typeof createQuickReplyReadRoutes>;
  productRoutes: ReturnType<typeof createProductRoutes>;
  workspaceRoutes: ReturnType<typeof createWorkspaceRoutes>;
  businessSettingsRoutes?: ReturnType<typeof createBusinessSettingsRoutes>;
  orderCustomerRoutes?: ReturnType<typeof createOrderCustomerRoutes>;
  customerDirectoryRoutes?: ReturnType<typeof createCustomerDirectoryRoutes>;
  customerFeaturesRoutes?: ReturnType<typeof createCustomerFeaturesRoutes>;
  orderRoutes?: ReturnType<typeof createOrderRoutes>;
  invoiceDraftRoutes?: ReturnType<typeof createActorBoundInvoiceDraftRoutes>;
  orderPaymentRoutes?: ReturnType<typeof createOrderPaymentRoutes>;
  customerPrivacyRoutes?: ReturnType<typeof createCustomerPrivacyRoutes>;
  receiptHealthRoutes?: ReturnType<typeof createReceiptHealthRoutes>;
  actorBoundReceiptHealthRoutes?: ReturnType<typeof createActorBoundReceiptHealthRoutes>;
  workspaceMemberRoutes?: ReturnType<typeof createWorkspaceMemberRoutes>;
  inventoryRoutes?: ReturnType<typeof createInventoryRoutes>;
  orderReturnRoutes?: ReturnType<typeof createOrderReturnRoutes>;
  aiAgentRoutes?: ReturnType<typeof createAiAgentRoutes>;
};

export type AppType = ReturnType<typeof createApp>;

export type BunRequestServer = {
  requestIP(request: Request): { address: string } | null;
};
