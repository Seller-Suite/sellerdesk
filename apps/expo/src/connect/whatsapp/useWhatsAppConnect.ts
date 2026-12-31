import { ApiError } from '@repo/api-client';
import { API_ERROR_CODES } from '@repo/contracts';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type {
  CompleteRequest,
  SetupEnvironment,
  SetupState,
  SignupCallbacks,
  SignupLaunch,
} from './types';
import {
  isExpectedSignupOrigin,
  isReturnLinkBound,
  isSafeReturnUrl,
  parseSignupMessage,
  readConnectLinkOnce,
  readHeldTicket,
  releaseConnectLink,
} from './utils';

export type UseWhatsAppConnectOptions = {
  environment: SetupEnvironment;
  /** Posts the signup result; keep its identity stable, because a different one ends the visit in progress. */
  complete: CompleteRequest;
  /**
   * Opens Meta's signup dialog and returns the window that will post its messages, so they can be tied to it. The
   * dialog's messages must echo `launch.nonce`, and the callbacks must not be called before this function returns.
   * Absent when no launcher is wired, which the page reports as unavailable.
   */
  launchSignup?: (callbacks: SignupCallbacks, launch: { nonce: string }) => SignupLaunch | null;
};

/** Everything one launch of the signup dialog owns, including its own copy of the ticket; it is discarded as a whole. */
type Visit = {
  nonce: string;
  /** The committed environment, client and launcher this visit began with; it is owned only while they are still committed. */
  config: Config;
  controller: AbortController;
  workspaceId: string;
  ticket: string | null;
  /** The window the dialog's messages must come from; null until the launcher has returned. */
  source: unknown;
  close: (() => void) | null;
  code: string | null;
  signupEvent: { wabaId: string; phoneNumberId: string } | null;
  hasSubmitted: boolean;
  /** A callback fired before the launcher returned, which cannot be tied to a window and fails the launch. */
  firedEarly: boolean;
  stopListening: () => void;
};

/** The environment, client and launcher of one committed render; handlers act only while theirs is still the committed one. */
type Config = {
  environment: SetupEnvironment;
  complete: CompleteRequest;
  launchSignup: UseWhatsAppConnectOptions['launchSignup'];
};

type View = { state: SetupState; config: Config };

/**
 * Runs the setup page's flow: read the ticket from the fragment once and clear it, wait for the signup code and the
 * `WA_EMBEDDED_SIGNUP` event in either order, then post them once. Each launch is one visit that copies the ticket
 * and owns its listener, window, nonce and request. A visit is live only while the page is mounted and laid out, it
 * is the latest registered launch, its window and nonce are set, and the environment and client it started with are
 * still in use. A visit that is no longer live ignores every later callback, message and response and aborts its
 * request; it never dispatches, navigates or releases anything that belongs to a newer visit.
 * Render it on the client only: the fragment does not exist during server rendering.
 */
export function useWhatsAppConnect({
  environment,
  complete,
  launchSignup,
}: UseWhatsAppConnectOptions) {
  const [link] = useState(() => readConnectLinkOnce(environment));
  // One identity per environment, client and launcher; a swap of any of them makes every handler of the old one stale.
  const config = useMemo<Config>(
    () => ({ environment, complete, launchSignup }),
    [environment, complete, launchSignup]
  );
  const [view, setView] = useState<View>(() => ({
    state: !link
      ? { kind: 'invalidLink' }
      : launchSignup
        ? { kind: 'ready', workspaceId: link.workspaceId }
        : { kind: 'unavailable' },
    config,
  }));
  // What is committed right now: the latest launch, the configuration in use and the view on screen.
  const registrationRef = useRef<Visit | null>(null);
  const committedRef = useRef<Config | null>(null);
  const viewRef = useRef(view);

  // Owned: this is the latest launch, and the configuration it started with is still the committed one.
  const isOwned = useCallback(
    (visit: Visit) => registrationRef.current === visit && committedRef.current === visit.config,
    []
  );
  // Live: owned, with the launched window and a non-empty nonce, so messages and responses can be tied to it.
  const isLive = useCallback(
    (visit: Visit) =>
      isOwned(visit) && visit.source !== null && visit.source !== undefined && visit.nonce !== '',
    [isOwned]
  );

  // Ends a visit: aborts its request, stops listening, closes its window and drops its secrets. Only its own state goes.
  const endVisit = useCallback((visit: Visit) => {
    visit.controller.abort();
    visit.stopListening();
    visit.code = null;
    visit.signupEvent = null;
    visit.ticket = null;
    try {
      visit.close?.();
    } catch {
      // A window that cannot be closed is already gone.
    }
    visit.close = null;
    if (registrationRef.current === visit) registrationRef.current = null;
  }, []);

  // Layout-time, so it takes effect before the next event: commits this configuration, and ends the visit and retires it on unmount or when the environment, client or launcher changes.
  useLayoutEffect(() => {
    committedRef.current = config;
    return () => {
      committedRef.current = null;
      if (registrationRef.current) endVisit(registrationRef.current);
    };
  }, [config, endVisit]);

  // Keeps the committed view where handlers can read it, instead of the view their own render captured.
  useLayoutEffect(() => {
    viewRef.current = view;
  }, [view]);

  // Moves an owned visit to a terminal state and ends it; a visit that is no longer owned does nothing.
  const stopVisit = useCallback(
    (visit: Visit, state: SetupState) => {
      if (!isOwned(visit) || visit.hasSubmitted) return;
      endVisit(visit);
      setView({ state, config: visit.config });
    },
    [isOwned, endVisit]
  );

  // Posts the visit's code and event exactly once, as soon as both have arrived, then forgets every secret.
  const submitWhenComplete = useCallback(
    (visit: Visit) => {
      if (!isLive(visit) || visit.hasSubmitted) return;
      const { ticket, code, signupEvent } = visit;
      if (!ticket || !code || !signupEvent) return;
      visit.hasSubmitted = true;
      // Nothing but the request below keeps the secrets, and no further message can reach this visit.
      visit.ticket = null;
      visit.code = null;
      visit.signupEvent = null;
      visit.stopListening();
      setView({
        state: { kind: 'submitting', workspaceId: visit.workspaceId },
        config: visit.config,
      });
      let request: ReturnType<CompleteRequest>;
      try {
        request = visit.config.complete(
          visit.workspaceId,
          { ticket, code, ...signupEvent },
          { signal: visit.controller.signal }
        );
      } catch (error) {
        request = Promise.reject(error);
      }
      request
        .then((result) => {
          if (!isLive(visit)) return;
          const isReturnLinkSafe =
            isSafeReturnUrl(result.returnUrl, visit.config.environment.returnLinkPolicy) &&
            isReturnLinkBound(result.returnUrl, {
              workspaceId: visit.workspaceId,
              attemptId: result.attemptId,
            });
          setView({
            state: { kind: 'finished', result, isReturnLinkSafe },
            config: visit.config,
          });
          if (isReturnLinkSafe && isLive(visit)) {
            visit.config.environment.openReturnUrl(result.returnUrl);
          }
        })
        .catch((error: unknown) => {
          if (!isLive(visit)) return;
          const isInvalidTicket =
            error instanceof ApiError && error.code === API_ERROR_CODES.CONNECT_ATTEMPT_INVALID;
          setView({
            state: { kind: isInvalidTicket ? 'invalidLink' : 'requestFailed' },
            config: visit.config,
          });
        })
        // Only this visit's own state is released; a newer visit and its ticket are untouched.
        .finally(() => endVisit(visit));
    },
    [isLive, endVisit]
  );

  // Handles one window message for a visit: Meta's exact origin, the launched window and the nonce must all match.
  const handleMessage = useCallback(
    (visit: Visit, event: { origin: string; source: unknown; data: unknown }) => {
      if (!isLive(visit) || visit.hasSubmitted) return;
      if (!isExpectedSignupOrigin(event.origin) || event.source !== visit.source) return;
      const message = parseSignupMessage(event.data);
      if (!message || message.nonce !== visit.nonce) return;
      if (message.kind === 'finish') {
        visit.signupEvent = { wabaId: message.wabaId, phoneNumberId: message.phoneNumberId };
        submitWhenComplete(visit);
        return;
      }
      stopVisit(visit, { kind: message.kind });
    },
    [isLive, submitWhenComplete, stopVisit]
  );

  // Opens the signup dialog from the person's tap. Every check runs before the ticket, the capability or the window is touched.
  const startSignup = useCallback(() => {
    // A handler kept from an earlier render does nothing once another configuration is committed.
    if (committedRef.current !== config || registrationRef.current) return;
    const { environment, launchSignup: launcher } = config;
    const latest = viewRef.current;
    if (!launcher || latest.config !== config || latest.state.kind !== 'ready') return;
    const ticket = readHeldTicket(environment);
    let nonce = '';
    try {
      nonce = environment.createNonce();
    } catch {
      nonce = '';
    }
    // The nonce call ran outside code; confirm nothing was replaced meanwhile.
    if (committedRef.current !== config || registrationRef.current) return;
    if (!ticket || !nonce) {
      setView({ state: { kind: 'failed' }, config });
      return;
    }
    const visit: Visit = {
      nonce,
      config,
      controller: new AbortController(),
      workspaceId: latest.state.workspaceId,
      ticket,
      source: null,
      close: null,
      code: null,
      signupEvent: null,
      hasSubmitted: false,
      firedEarly: false,
      stopListening: () => undefined,
    };
    // The visit now owns the only copy of the ticket.
    releaseConnectLink(environment);
    registrationRef.current = visit;
    setView({ state: { kind: 'waiting', workspaceId: visit.workspaceId }, config });
    visit.stopListening = environment.listenForMessages((event) => handleMessage(visit, event));

    let launched: SignupLaunch | null = null;
    try {
      launched = launcher(
        {
          onCode: (code) => {
            if (visit.source === null) visit.firedEarly = true;
            else if (isLive(visit) && !visit.hasSubmitted) {
              visit.code = code;
              submitWhenComplete(visit);
            }
          },
          onAbort: (reason) => {
            if (visit.source === null) visit.firedEarly = true;
            else stopVisit(visit, { kind: reason });
          },
        },
        { nonce }
      );
    } catch {
      launched = null;
    }
    const hasWindow =
      launched !== null && launched.source !== null && launched.source !== undefined;
    if (!hasWindow || visit.firedEarly) {
      // Without the launched window, or with a callback that raced the launch, nothing can be tied to this visit.
      try {
        launched?.close?.();
      } catch {
        // Already gone.
      }
      stopVisit(visit, { kind: 'failed' });
      return;
    }
    if (!isOwned(visit)) {
      // The page was unmounted or the configuration replaced while the launcher ran: close what it opened and do nothing else.
      try {
        launched?.close?.();
      } catch {
        // Already gone.
      }
      endVisit(visit);
      return;
    }
    visit.source = launched?.source ?? null;
    visit.close = launched?.close ?? null;
  }, [config, isOwned, isLive, handleMessage, submitWhenComplete, stopVisit, endVisit]);

  // Sends the person back to SellerDesk when the automatic return was blocked or missed; only for a finished result of the committed configuration.
  const returnToSellerDesk = useCallback(() => {
    if (committedRef.current !== config || !link) return;
    const latest = viewRef.current;
    if (latest.config !== config || latest.state.kind !== 'finished') return;
    if (!latest.state.isReturnLinkSafe) return;
    const { returnUrl, attemptId } = latest.state.result;
    if (
      !isSafeReturnUrl(returnUrl, config.environment.returnLinkPolicy) ||
      !isReturnLinkBound(returnUrl, { workspaceId: link.workspaceId, attemptId })
    ) {
      return;
    }
    config.environment.openReturnUrl(returnUrl);
  }, [config, link]);

  // A visit shown for an environment or client that is no longer in use is not a coherent one: ask to start again.
  const state: SetupState = view.config === config ? view.state : { kind: 'invalidLink' };

  return { state, startSignup, returnToSellerDesk };
}
