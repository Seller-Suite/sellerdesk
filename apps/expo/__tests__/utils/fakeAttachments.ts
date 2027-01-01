import type { InboxAttachmentDownloadUrl } from '@repo/contracts';
import { Dimensions } from 'react-native';

import type { AttachmentDownloadScope, AttachmentTrayItem } from '@/inbox/attachments/types';

import { uuid } from './fakeInboxServer';

export const ATTACHMENT_WORKSPACE_ID = uuid(501);
export const ATTACHMENT_TEST_POLICY = {
  downloadUrlOrigin: 'https://files.example.test',
  downloadUrlTtlSeconds: 90,
};
export const attachmentTestNow = () => Date.parse('2031-05-05T10:00:00.000Z');
const testClient = {};
export function buildAttachmentScope(
  copiedAttachmentIds: readonly string[],
  overrides: Partial<AttachmentDownloadScope> = {}
): AttachmentDownloadScope {
  return {
    userId: 'user-test',
    sessionId: 'session-test',
    sessionUserId: 'user-test',
    client: testClient,
    workspaceId: ATTACHMENT_WORKSPACE_ID,
    memberId: uuid(702),
    messageId: uuid(701),
    openingId: 'opening-test',
    permissions: ['inbox.read'],
    ready: true,
    attachmentIds: copiedAttachmentIds,
    copiedAttachmentIds,
    ...overrides,
  };
}
/** A distinctive signed-URL token; a test that finds it in a tree, a state or a log has found a leak. */
export const SIGNED_URL_MARKER = 'TEST-ONLY-signed-token-7f3a9c';

/** Builds one synthetic tray item; the defaults describe a copied 2 KB PDF. */
export function buildTrayAttachment(
  n: number,
  overrides: Partial<AttachmentTrayItem> = {}
): AttachmentTrayItem {
  return {
    id: uuid(600 + n),
    kind: 'file',
    fileName: `TEST-ONLY invoice ${n}.pdf`,
    contentType: 'application/pdf',
    byteSize: 2048,
    copyStatus: 'copied',
    ...overrides,
  };
}

/** Builds the signed-URL answer for one attachment; its URL carries the marker token and no storage path. */
export function buildDownloadUrl(
  attachmentId: string,
  overrides: Partial<InboxAttachmentDownloadUrl> = {}
): InboxAttachmentDownloadUrl {
  return {
    workspaceId: ATTACHMENT_WORKSPACE_ID,
    attachmentId,
    url: `https://files.example.test/TEST-ONLY/${SIGNED_URL_MARKER}?expires=1`,
    expiresAt: '2031-05-05T10:01:30.000Z',
    kind: 'file',
    contentType: 'application/pdf',
    fileName: 'TEST-ONLY invoice.pdf',
    byteSize: 2048,
    ...overrides,
  };
}

/** Sets the window width that the layout hook reads, so a test can choose a phone or a laptop layout. */
export function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}
