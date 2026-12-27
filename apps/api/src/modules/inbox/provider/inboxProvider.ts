import type { ProviderEvent } from './providerEvents';
export interface InboxProvider {
  verifyChallenge(mode: string | undefined, token: string | undefined): boolean;
  verifyAndParseWebhook(
    source: 'instagram' | 'whatsapp',
    raw: Uint8Array,
    signature: string | undefined
  ): ProviderEvent[] | 'bad_signature' | 'invalid_json' | 'unsupported_event' | 'not_ready';
  // Capabilities remain absent until their implementations ship.
  sendMessage?(channelId: string, messageId: string): Promise<string>;
  listTemplates?(channelId: string): Promise<readonly string[]>;
  startChannelConnect?(workspaceId: string): Promise<string>;
  completeWhatsAppConnect?(attemptId: string, code: string): Promise<string>;
  getChannelHealth?(channelId: string): Promise<string>;
  disconnectChannel?(channelId: string): Promise<void>;
  downloadAttachment?(attachmentId: string): Promise<Uint8Array>;
}
