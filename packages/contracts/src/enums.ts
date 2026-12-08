export enum UserRole {
  USER = 'user',
  ADMIN = 'admin',
}

/** A member's role inside one workspace; permissions come from this role (docs/unified-inbox/08). */
export enum WorkspaceRole {
  OWNER = 'owner',
  ADMIN = 'admin',
  MODERATOR = 'moderator',
  AGENT = 'agent',
}

export enum ConversationStatus {
  OPEN = 'open',
  PENDING = 'pending',
  SNOOZED = 'snoozed',
  RESOLVED = 'resolved',
}

export enum InboxTab {
  ALL = 'all',
  UNREAD = 'unread',
  NEEDS_ACTION = 'needs_action',
  RESOLVED = 'resolved',
}

export enum ChannelType {
  WHATSAPP = 'whatsapp',
  INSTAGRAM = 'instagram',
}

export enum ChannelStatus {
  CONNECTING = 'connecting',
  CONNECTED = 'connected',
  REAUTHORIZATION_REQUIRED = 'reauthorization_required',
  DISCONNECTED = 'disconnected',
  ERROR = 'error',
}

export enum MessageDirection {
  INCOMING = 'incoming',
  OUTGOING = 'outgoing',
}

export enum MessageKind {
  TEXT = 'text',
  MEDIA = 'media',
  TEMPLATE = 'template',
  LOCATION = 'location',
  CONTACT_CARD = 'contact_card',
  UNSUPPORTED = 'unsupported',
}

export enum MessageOrigin {
  CUSTOMER = 'customer',
  SELLER = 'seller',
  NATIVE_ECHO = 'native_echo',
}

export enum DeliveryStatus {
  PENDING = 'pending',
  SENT = 'sent',
  DELIVERED = 'delivered',
  READ = 'read',
  FAILED = 'failed',
}

export enum OutboxStatus {
  PENDING = 'pending',
  SENDING = 'sending',
  SENT = 'sent',
  FAILED = 'failed',
  ABANDONED = 'abandoned',
}

export enum WindowState {
  OPEN = 'open',
  CLOSING_SOON = 'closing_soon',
  EXPIRED = 'expired',
}

export enum NeedsActionReason {
  CUSTOMER_WAITING = 'customer_waiting',
  MANUAL = 'manual',
}

export enum WebhookEventStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  DONE = 'done',
  FAILED = 'failed',
  DEAD = 'dead',
}

export enum CopyStatus {
  PENDING = 'pending',
  COPIED = 'copied',
  FAILED = 'failed',
  EXPIRED = 'expired',
}

export enum AttachmentKind {
  IMAGE = 'image',
  VIDEO = 'video',
  AUDIO = 'audio',
  FILE = 'file',
  LOCATION = 'location',
  CONTACT = 'contact',
  STICKER = 'sticker',
  STORY = 'story',
  SHARE = 'share',
  UNSUPPORTED = 'unsupported',
}

export enum TimelineEventType {
  ORDER_DRAFT_CREATED = 'order_draft_created',
}

export enum WorkspaceStatus {
  ACTIVE = 'active',
  DELETING = 'deleting',
}

/** Actions recorded in the append-only audit log (docs/unified-inbox/02 §1.5). */
export enum AuditAction {
  CHANNEL_CONNECTED = 'channel.connected',
  CHANNEL_DISCONNECTED = 'channel.disconnected',
  CREDENTIAL_REVOKED = 'credential.revoked',
  WORKSPACE_CREATED = 'workspace.created',
  WORKSPACE_SETTINGS_UPDATED = 'workspace.settings_updated',
  MEMBER_INVITED = 'member.invited',
  INVITATION_ACCEPTED = 'invitation.accepted',
  INVITATION_REVOKED = 'invitation.revoked',
  MEMBER_ROLE_CHANGED = 'member.role_changed',
  MEMBER_REMOVED = 'member.removed',
  MEMBER_LEFT = 'member.left',
  CUSTOMER_ERASED = 'customer.erased',
  CONVERSATION_RESYNCED = 'conversation.resynced',
  WORKSPACE_DELETION_STARTED = 'workspace.deletion_started',
  WORKSPACE_DELETED = 'workspace.deleted',
  BILLING_SUBSCRIPTION_ASSIGNED = 'billing.subscription_assigned',
  BILLING_ACCOUNT_SUSPENDED = 'billing.account_suspended',
  BILLING_ACCOUNT_REACTIVATED = 'billing.account_reactivated',
  BILLING_OVERRIDE_SET = 'billing.override_set',
  BILLING_OVERRIDE_REMOVED = 'billing.override_removed',
}

/** Plans a billing account can be subscribed to (docs/unified-inbox/07). */
export enum PlanCode {
  BASIC = 'basic',
  GROWTH = 'growth',
  PRO = 'pro',
}

/** Whether a billing account may write; a suspended one refuses new writes (docs/unified-inbox/07 EN-10). */
export enum BillingAccountStatus {
  ACTIVE = 'active',
  SUSPENDED = 'suspended',
}

/** The payment state of the current subscription row. */
export enum SubscriptionStatus {
  ACTIVE = 'active',
  PAST_DUE = 'past_due',
}

/** Who wrote a subscription row: SellerDesk itself when the billing account is created, or a payment gateway webhook. */
export enum SubscriptionSource {
  SYSTEM = 'system',
  GATEWAY = 'gateway',
}

/** Why a subscription row stopped being current; null while it is current. */
export enum SubscriptionEndedReason {
  REPLACED = 'replaced',
  CANCELED = 'canceled',
  EXPIRED = 'expired',
}
