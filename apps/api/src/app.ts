import { Hono } from 'hono';

import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/errorHandler';
import { requestIdMiddleware } from './middleware/requestId';
import type { RequestContext, WorkspaceContext } from './middleware/types';
import { AUTH_BASE_PATH } from './modules/auth/constants';
import { WORKSPACES_BASE_PATH } from './modules/workspaces/constants';
import type { AppDependencies } from './types';

/** Builds the API and mounts the injected routers under their public prefixes. */
export function createApp({
  corsOrigins,
  authHandler,
  inboxRoutes,
  inboxLinkedCustomerRoutes = new Hono<WorkspaceContext>(),
  templateChooserRoutes = new Hono<WorkspaceContext>(),
  quickReplyReadRoutes = new Hono<WorkspaceContext>(),
  productRoutes,
  workspaceRoutes,
  businessSettingsRoutes = new Hono<WorkspaceContext>(),
  orderCustomerRoutes = new Hono<WorkspaceContext>(),
  customerDirectoryRoutes = new Hono<WorkspaceContext>(),
  customerFeaturesRoutes = new Hono<WorkspaceContext>(),
  orderRoutes = new Hono<WorkspaceContext>(),
  invoiceDraftRoutes = new Hono<WorkspaceContext>(),
  orderPaymentRoutes = new Hono<WorkspaceContext>(),
  customerPrivacyRoutes = new Hono<WorkspaceContext>(),
  receiptHealthRoutes = new Hono<WorkspaceContext>(),
  actorBoundReceiptHealthRoutes = new Hono<WorkspaceContext>(),
  workspaceMemberRoutes = new Hono<WorkspaceContext>(),
  inventoryRoutes = new Hono<WorkspaceContext>(),
  orderReturnRoutes = new Hono<WorkspaceContext>(),
  aiAgentRoutes = new Hono<WorkspaceContext>(),
  webhookRoutes = new Hono<RequestContext>(),
}: AppDependencies) {
  return new Hono<RequestContext>()
    .use('*', requestIdMiddleware)
    .use('*', corsMiddleware(corsOrigins))
    .onError(errorHandler)
    .get('/health', (c) => c.json({ status: 'ok' }))
    .route('/webhooks/meta', webhookRoutes)
    .route(AUTH_BASE_PATH, authHandler)
    .route('/', inboxLinkedCustomerRoutes)
    .route('/', inboxRoutes)
    .route('/', templateChooserRoutes)
    .route('/', quickReplyReadRoutes)
    .route('/', receiptHealthRoutes)
    .route('/', actorBoundReceiptHealthRoutes)
    .route('/', orderCustomerRoutes)
    .route('/', customerDirectoryRoutes)
    .route('/', customerFeaturesRoutes)
    .route('/', invoiceDraftRoutes)
    .route('/', orderRoutes)
    .route('/', productRoutes)
    .route('/', orderPaymentRoutes)
    .route('/', customerPrivacyRoutes)
    .route('/', businessSettingsRoutes)
    .route('/', workspaceMemberRoutes)
    .route('/', inventoryRoutes)
    .route('/', orderReturnRoutes)
    .route('/', aiAgentRoutes)
    .route(WORKSPACES_BASE_PATH, workspaceRoutes);
}

export type { AppType } from './types';
export type { InboxAssignmentAppType } from './modules/inboxAssignment/routes';
export type { InboxAttachmentsAppType } from './modules/inboxAttachments/routes';
export type { ActorBoundReceiptHealthAppType } from './modules/inbox/readiness/actorBoundRoutes';

export type { ActorBoundInvoiceDraftAppType } from './modules/orders/invoiceDraftRoutes';

export type { CustomerTagsAppType } from './modules/customerTags/routes';

export type { QuickReplyReadAppType } from './modules/quickReplies/routes';

export type { OperationRecoveryAppType } from './modules/operationRecovery/routes';

export type { ActorBoundTemplatePreviewAppType } from './modules/inbox/templateChooser/actorBoundRoutes';

export type { RegisteredWriterAppType } from './modules/operationRecovery/registeredWriterRoutes';
