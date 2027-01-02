export {
  createApiClient,
  createScopedApiClient,
  type ApiClient,
  type ApiClientOptions,
} from './client';
export {
  createAuthenticatedFetch,
  registerRequestDispatchGuard,
  type ApiAuthOptions,
} from './authenticatedFetch';
export { ApiError, toApiError } from './errors';
export { ApiClientProvider, useApiClient, type ApiClientProviderProps } from './provider';
export {
  createIdempotencyKey,
  createIdempotentRequestKeys,
  type IdempotentRequestKeys,
} from './idempotencyKeys';
export {
  createWorkspace,
  listWorkspaces,
  type CreateWorkspaceOptions,
  type CreateWorkspaceOutcome,
} from './workspaces';

export { getOrder, listOrders, searchOrders } from './orders';
export { createOrder, type CreateOrderOptions, type CreateOrderOutcome } from './createOrder';
export { getOrderDetail, type OrderRequestOptions, type OrderScope } from './orderDetail';
export { getPaymentHistory } from './paymentHistory';
export { getReceiptHealth, RECEIPT_HEALTH_WORKSPACE_MISMATCH } from './receiptHealth';
export { getStockHistory, type StockHistoryFilters } from './stockHistory';
export { getReturnPosition, getActorBoundReturnPosition } from './returnPosition';
export { listInboxConversations } from './inboxConversations';
export {
  approveOrderReturn,
  cancelOrder,
  closeOrderReturn,
  confirmOrder,
  deliverOrder,
  packOrder,
  processOrder,
  receiveOrderReturn,
  recordOrderPayment,
  recordOrderRefund,
  rejectOrderReturn,
  requestOrderReturn,
  restockOrderReturn,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
  type LedgerEntryBody,
  type RecordedLedgerEntry,
  type RestockLineInput,
} from './orderLifecycle';
export {
  listCatalogProducts,
  listCatalogVariants,
  type CatalogProductsPage,
  type CatalogVariantsPage,
} from './catalog';

export { searchOrderCustomers } from './customerPicker';
export { getBusinessSettings, updateBusinessSettings } from './businessSettings';
export { getCustomerDirectoryDetail, listCustomerDirectory } from './customerDirectory';
export {
  createCustomerSegmentClient,
  listCustomerSegmentTags,
  searchCustomerSegment,
  type CustomerSegmentClient,
} from './customerSegments';

export {
  createProduct,
  isSkuConflictError,
  isIdempotencyConflictError,
  type CreateProductInput,
  type CreateProductOptions,
  type CreateProductOutcome,
  type CreatedProduct,
} from './createProduct';

export { listApprovedTemplates, type TemplateChooserFilters } from './templateChooser';

export { getWorkspaceWriteCapabilities } from './workspaceWriteCapabilities';

export { getCustomerErasureImpact, type CustomerPrivacyScope } from './customerPrivacy';

export { adjustStock, type AdjustStockOptions, type AdjustStockOutcome } from './adjustStock';

export {
  changeWorkspaceMemberRole,
  getMemberManagement,
  getActorBoundMemberManagement,
  MemberManagementReadRetired,
  MemberManagementScopeMismatch,
  removeWorkspaceMember,
  type MemberManagementReadAttempt,
  type MemberChangeOptions,
  type WorkspaceMemberScope,
} from './workspaceMembers';

export { AiProposalScopeError, requestAiProposal } from './aiCopilot';

export {
  ASSIGNMENT_RESPONSE_MISMATCH_MESSAGE,
  AssignmentAttemptRetiredError,
  changeActorBoundAssignment,
  getActorBoundAssignment,
  listActorBoundAssignmentMembers,
  type ActorBoundAssignmentAttempt,
  AssignmentResponseMismatchError,
  changeConversationAssignment,
  createInboxAssignmentClient,
  getConversationAssignment,
  listAssignableMembers,
  type AssignmentRequestOptions,
  type ConversationScope,
  type InboxAssignmentClient,
} from './inboxAssignment';

export {
  ConnectResponseMismatchError,
  completeWhatsAppConnect,
  connectAttemptQueryKey,
  connectAttemptRefetchInterval,
  disconnectWhatsAppChannel,
  getConnectAttempt,
  pollConnectAttempt,
  startWhatsAppConnect,
  type ConnectPollEnd,
  type WhatsAppConnectClientOptions,
  type WhatsAppConnectStartOptions,
} from './whatsappConnect';

export {
  ATTACHMENT_RESPONSE_MISMATCH_MESSAGE,
  AttachmentResponseMismatchError,
  createInboxAttachmentsClient,
  getInboxAttachmentDownloadUrl,
  getInboxAttachmentUploadReceipt,
  type AttachmentRequestOptions,
  type InboxAttachmentsClient,
} from './inboxAttachments';
export { listInboxChannelRoster } from './inboxChannelRoster';
export * from './actorBoundReceiptHealth';

export * from './actorBoundInvoiceDraft';

export * from './editProductMetadata';

export * from './customerTags';
export * from './customerProfileEdit';
export * from './customerNotes';

export * from './inboxOutbound';

export * from './quickReplies';

export * from './operationRecovery';

export * from './actorBoundTemplatePreview';

export * from './inboxLinkedCustomer';

export * from './registeredWriter';
