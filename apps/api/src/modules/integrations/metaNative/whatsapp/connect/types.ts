import type { Database } from '@repo/database';

import type { Transaction } from '../../../../inbox/types';

export type { Transaction };

/** A phone number the WABA owns, as the provider describes it. */
export type DiscoveredNumber = {
  wabaId: string;
  phoneNumberId: string;
  verifiedName: string | null;
  displayPhoneNumber: string | null;
  isCoexistence: boolean;
};

export type NumberHealth = { status: string; qualityRating: string | null };

/** Everything the connect flow needs from Meta; each call is made at most once and is never retried. */
export interface WhatsAppConnectGateway {
  /** Exchanges the one-time signup code for an access token. */
  exchangeCode(input: { attemptId: string; code: string }): Promise<{
    accessToken: string;
    tokenExpiresAt: Date | null;
  }>;
  /** Finds the signed-up number among the WABA's numbers, or null when it is not there. */
  discoverNumber(input: {
    accessToken: string;
    wabaId: string;
    phoneNumberId: string;
  }): Promise<DiscoveredNumber | null>;
  /** Subscribes the app to the WABA's webhook fields. */
  subscribeApp(input: {
    accessToken: string;
    wabaId: string;
    isCoexistence: boolean;
  }): Promise<void>;
  /** Reads back the webhook fields the app is subscribed to. */
  readSubscriptions(input: { accessToken: string; wabaId: string }): Promise<readonly string[]>;
  /** Reads the number's status and quality. */
  readHealth(input: { accessToken: string; phoneNumberId: string }): Promise<NumberHealth>;
}

/** Persists a channel access token encrypted, inside the caller's transaction; the encryption lives with the credential owner. */
export interface ChannelCredentialWriter {
  write(
    tx: Transaction,
    input: {
      workspaceId: string;
      channelId: string;
      accessToken: string;
      tokenExpiresAt: Date | null;
    }
  ): Promise<void>;
}

export type WhatsAppConnectDependencies = {
  db: Database;
  gateway: WhatsAppConnectGateway;
  credentials: ChannelCredentialWriter;
  /** HTTPS origin of the SellerDesk web app that serves the setup page and web return screen. */
  webBaseUrl: string;
  /** Custom URL scheme of the native app for the return link. */
  appScheme: string;
};

export type ReadinessVerdict = { ready: true } | { ready: false; reason: string };
