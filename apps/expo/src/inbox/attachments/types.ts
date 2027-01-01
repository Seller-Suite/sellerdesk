import type {
  ATTACHMENT_KINDS,
  COPY_STATES,
  AttachmentDownloadPolicy,
  InboxAttachmentDownloadUrl,
} from '@repo/contracts';

/** A kind of copied attachment, as the contract names it. */
export type AttachmentTrayKind = (typeof ATTACHMENT_KINDS)[number];

/** Where a copied attachment stands on the server; only a copied one can be opened. */
export type AttachmentCopyStatus = (typeof COPY_STATES)[number];

/** Why one open failed; the tray words each kind differently and offers Retry only where a retry can help. */
export type AttachmentDownloadFailure =
  'denied' | 'notFound' | 'unavailable' | 'network' | 'mismatch';

/** One attachment's open state. It holds a status and, for a failure, only its kind; it never holds a signed URL. */
export type AttachmentDownloadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'opened' }
  | { status: 'failed'; failure: AttachmentDownloadFailure };

/** The open state of every attachment the hook has touched; an attachment that is absent is idle. */
export type AttachmentDownloadMap = Readonly<Record<string, AttachmentDownloadState>>;

/** The server call the tray needs: one signed download URL for one attachment, cancellable through the signal. */
export type InboxAttachmentsApi = {
  loadDownloadUrl: (
    attachmentId: string,
    options?: { signal?: AbortSignal }
  ) => Promise<InboxAttachmentDownloadUrl>;
};

/**
 * The central host must supply real coherent actor/session/client/message/visit proof and copied row IDs.
 * During transient readiness loss retain the identity with ready=false; null means a retired identity.
 */
export type AttachmentDownloadScope = {
  userId: string;
  sessionId: string;
  sessionUserId: string;
  client: object;
  workspaceId: string;
  /** The current authoritative membership of this user in that workspace. */
  memberId: string;
  messageId: string;
  openingId: string;
  permissions: readonly string[];
  ready: boolean;
  /** IDs from the current message's authoritative attachment projection (including non-copied statuses). */
  attachmentIds: readonly string[];
  copiedAttachmentIds: readonly string[];
};

/** The injected collaborators of the open hook: the URL loader and the host's way of opening a URL. */
export type AttachmentDownloadParams = {
  loadDownloadUrl: InboxAttachmentsApi['loadDownloadUrl'];
  openUrl: (url: string) => void | Promise<void>;
  scope: AttachmentDownloadScope | null;
  policy: AttachmentDownloadPolicy;
  now?: () => number;
};

/** What the tray reads from the hook: each attachment's open state and the request to open one. */
export type AttachmentDownloadView = {
  downloads: AttachmentDownloadMap;
  open: (attachmentId: string) => void;
  canRead: boolean;
  isDenied: boolean;
};

/** One attachment of a message as the tray receives it, taken from the copied attachment list. */
export type AttachmentTrayItem = {
  id: string;
  kind: AttachmentTrayKind;
  fileName: string | null;
  contentType: string | null;
  byteSize: number | null;
  copyStatus: AttachmentCopyStatus;
};

/** What the tray renders for one row: its names, kind and size, the actions it may show, and at most one notice. */
export type AttachmentRowView = {
  /** The name shown on screen, cut with an ellipsis when it is long. */
  name: string;
  /** The whole sanitised name, used for spoken labels. */
  accessibleName: string;
  /** The kind caption, shown only when the attachment has its own file name. */
  kindLabel: string | null;
  sizeLabel: string | null;
  canOpen: boolean;
  isOpening: boolean;
  canRetry: boolean;
  notice: { text: string; tone: 'muted' | 'error' } | null;
};

/** The props of the tray: its attachments, each one's open state and the request to open one. */
export type AttachmentTrayProps = {
  attachments: readonly AttachmentTrayItem[];
  downloads: AttachmentDownloadMap;
  onOpen: (attachmentId: string) => void;
};
