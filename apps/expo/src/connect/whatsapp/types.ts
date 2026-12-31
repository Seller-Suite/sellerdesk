import type { WhatsappConnectCompleteInput, WhatsappConnectCompleteResult } from '@repo/contracts';

/** What the setup page can show; each value is a real, distinct state of the flow. */
export type SetupState =
  | { kind: 'invalidLink' }
  | { kind: 'ready'; workspaceId: string }
  | { kind: 'unavailable' }
  | { kind: 'waiting'; workspaceId: string }
  | { kind: 'submitting'; workspaceId: string }
  | { kind: 'dismissed' }
  | { kind: 'failed' }
  | { kind: 'requestFailed' }
  | {
      kind: 'finished';
      result: WhatsappConnectCompleteResult;
      isReturnLinkSafe: boolean;
    };

/** A message from the signup dialog, reduced to the cases the flow reacts to. */
export type SignupMessage =
  | { kind: 'finish'; wabaId: string; phoneNumberId: string; nonce: string | null }
  | { kind: 'dismissed'; nonce: string | null }
  | { kind: 'failed'; nonce: string | null };

/** Callbacks the signup launcher uses to report what the dialog produced. */
export type SignupCallbacks = {
  /** The one-time authorisation code from the dialog; it is held in memory and posted once. */
  onCode: (code: string) => void;
  /** The dialog reported cancellation or an error without a usable code. */
  onAbort: (reason: 'dismissed' | 'failed') => void;
};

/** The browser capabilities the page needs, injected so the page itself stays free of globals. */
export type SetupEnvironment = {
  /** Reads the raw URL fragment, for example `#ticket=…&workspaceId=…`. */
  readFragment: () => string;
  /** Removes the fragment from the address bar and history so the ticket does not linger. */
  clearFragment: () => void;
  /** Subscribes to window messages; returns the unsubscribe function. */
  listenForMessages: (
    handler: (event: { origin: string; source: unknown; data: unknown }) => void
  ) => () => void;
  /** A fresh unguessable value for one signup launch; the dialog's messages must echo it. */
  createNonce: () => string;
  /** Navigates to the return link. */
  openReturnUrl: (url: string) => void;
  /** The only destinations a return link may point to. */
  returnLinkPolicy: { webOrigin: string; appScheme: string };
};

/** What a launcher returns so messages can be tied to the dialog it opened: the window that will post them. */
export type SignupLaunch = {
  source: unknown;
  /** Closes the dialog; called when the visit ends or goes stale before it finished. */
  close?: () => void;
};

export type CompleteRequest = (
  workspaceId: string,
  input: WhatsappConnectCompleteInput,
  options?: { signal?: AbortSignal }
) => Promise<WhatsappConnectCompleteResult>;
