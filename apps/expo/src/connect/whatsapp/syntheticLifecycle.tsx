import {
  ApiError,
  disconnectWhatsAppChannel,
  getConnectAttempt,
  startWhatsAppConnect,
  type WhatsAppConnectStartOptions,
} from '@repo/api-client';
import type { ConnectAttemptStatus } from '@repo/contracts';
import { Banner, Button, Text } from '@repo/ui';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';

type SyntheticScope = {
  workspaceId: string;
  memberId: string;
  actorUserId: string;
  /** Aborted when the current session/actor is retired, even if the same user signs in again. */
  authSignal: AbortSignal;
};

export type SyntheticWhatsAppLifecycleProps = {
  scope: SyntheticScope;
  /** Explicitly injected test-only transport. Do not mount this host in the application router. */
  syntheticClient: WhatsAppConnectStartOptions & { fetch: typeof fetch };
  /** Opens a local synthetic setup page. The one-time URL is never stored by this host. */
  openSyntheticSetup: (setupUrl: string) => void;
};

type Phase =
  | { kind: 'idle'; reconnectChannelId?: string }
  | { kind: 'starting' }
  | { kind: 'checking' }
  | {
      kind: 'attempt';
      attemptId: string;
      reconnectChannelId?: string;
      status?: ConnectAttemptStatus;
    }
  | { kind: 'disconnecting' }
  | { kind: 'disconnected'; channelId: string }
  | { kind: 'refused' }
  | { kind: 'unconfirmed' };

type Config = Pick<SyntheticWhatsAppLifecycleProps, 'syntheticClient' | 'openSyntheticSetup'> & {
  authSignal: AbortSignal;
};

type Visit = {
  config: Config;
  phase: Phase;
  controller: AbortController;
};

const INITIAL_PHASE: Phase = { kind: 'idle' };
const REFUSED_PHASE: Phase = { kind: 'refused' };

/**
 * Staged synthetic-only management host. It demonstrates the authenticated initiating and return
 * flow without provisioning a provider, adding a live launcher or mounting a production route.
 * An attempt result describes that attempt, not the present health of a channel.
 */
export function SyntheticWhatsAppLifecycle(props: SyntheticWhatsAppLifecycleProps) {
  const { workspaceId, memberId, actorUserId, authSignal } = props.scope;
  return (
    <ScopedLifecycle
      key={JSON.stringify([workspaceId, memberId, actorUserId])}
      {...props}
      authSignal={authSignal}
    />
  );
}

function ScopedLifecycle({
  scope: { workspaceId },
  syntheticClient,
  openSyntheticSetup,
  authSignal,
}: SyntheticWhatsAppLifecycleProps & { authSignal: AbortSignal }) {
  const config = useMemo(
    () => ({ authSignal, syntheticClient, openSyntheticSetup }),
    [authSignal, syntheticClient, openSyntheticSetup]
  );
  const current = useRef<Visit | null>(null);
  const [view, setView] = useState<{ config: Config; phase: Phase }>({
    config,
    phase: INITIAL_PHASE,
  });
  const phase = authSignal.aborted
    ? REFUSED_PHASE
    : view.config === config
      ? view.phase
      : INITIAL_PHASE;

  // Retire each committed client, launcher and auth visit before retained callbacks can act.
  useLayoutEffect(() => {
    const controller = new AbortController();
    const visit: Visit = { config, phase: INITIAL_PHASE, controller };
    current.current = visit;
    const refuse = () => {
      controller.abort();
      if (current.current === visit) {
        current.current = null;
        setView({ config, phase: REFUSED_PHASE });
      }
    };
    config.authSignal.addEventListener('abort', refuse);
    if (config.authSignal.aborted) controller.abort();
    return () => {
      config.authSignal.removeEventListener('abort', refuse);
      controller.abort();
      if (current.current === visit) current.current = null;
    };
  }, [config]);

  // A retained callback belongs to a particular committed configuration and rendered phase.
  const owned = (visit: Visit) =>
    current.current === visit && !visit.controller.signal.aborted && !config.authSignal.aborted;
  const activeVisit = () => {
    const visit = current.current;
    return visit?.config === config && visit.phase === phase && owned(visit) ? visit : null;
  };
  const update = (visit: Visit, next: Phase) => {
    if (!owned(visit) || !current.current) return;
    current.current.phase = next;
    setView({ config, phase: next });
  };
  const fail = (visit: Visit, error: unknown) => {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      update(visit, { kind: 'refused' });
    } else {
      // A mutation's outcome could be unknown. Never offer an automatic/repeated mutation.
      update(visit, { kind: 'unconfirmed' });
    }
  };

  async function start() {
    const visit = activeVisit();
    if (!visit) return;
    const previous = visit.phase;
    if (previous.kind !== 'idle' && previous.kind !== 'disconnected') return;
    update(visit, { kind: 'starting' });
    try {
      const reconnectChannelId =
        previous.kind === 'disconnected' ? previous.channelId : previous.reconnectChannelId;
      const result = await startWhatsAppConnect(
        syntheticClient,
        workspaceId,
        { returnTarget: 'web', ...(reconnectChannelId ? { reconnectChannelId } : {}) },
        { signal: visit.controller.signal }
      );
      if (!owned(visit)) return;
      // Keep only the attempt identity. Check its status even if navigation fails; never reopen the ticket.
      update(visit, { kind: 'attempt', attemptId: result.attemptId, reconnectChannelId });
      try {
        openSyntheticSetup(result.setupUrl);
      } catch {
        // Navigation may already have happened; the status read is the safe recovery path.
      }
    } catch (error) {
      fail(visit, error);
    }
  }

  async function check() {
    const visit = activeVisit();
    if (!visit || visit.phase.kind !== 'attempt') return;
    const { attemptId, reconnectChannelId } = visit.phase;
    update(visit, { kind: 'checking' });
    try {
      const status = await getConnectAttempt(syntheticClient, workspaceId, attemptId, {
        signal: visit.controller.signal,
      });
      update(visit, { kind: 'attempt', attemptId, reconnectChannelId, status });
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) fail(visit, error);
      else update(visit, { kind: 'attempt', attemptId, reconnectChannelId });
    }
  }

  async function disconnect() {
    const visit = activeVisit();
    if (!visit || visit.phase.kind !== 'attempt') return;
    const status = visit.phase.status;
    if (status?.status !== 'completed' || !status.resultChannelId) return;
    update(visit, { kind: 'disconnecting' });
    try {
      const result = await disconnectWhatsAppChannel(
        syntheticClient,
        workspaceId,
        status.resultChannelId,
        { signal: visit.controller.signal }
      );
      update(visit, { kind: 'disconnected', channelId: result.channelId });
    } catch (error) {
      fail(visit, error);
    }
  }

  const status = phase.kind === 'attempt' ? phase.status : undefined;
  const canRestart =
    status?.status === 'failed' || status?.status === 'expired' || status?.status === 'cancelled';
  return (
    <View className="gap-3" testID="synthetic-whatsapp-lifecycle">
      <Text accessibilityRole="header" variant="heading">
        WhatsApp synthetic setup
      </Text>
      <Text variant="body">Local staged flow only. No live WhatsApp account is connected.</Text>
      {phase.kind === 'idle' || phase.kind === 'disconnected' ? (
        <Button
          label={phase.kind === 'idle' ? 'Start synthetic setup' : 'Reconnect synthetic channel'}
          onPress={() => void start()}
        />
      ) : null}
      {phase.kind === 'attempt' ? (
        <>
          <Text accessibilityLiveRegion="polite" variant="body">
            {status
              ? `Last verified attempt: ${status.status}`
              : 'Check the setup attempt for its result.'}
          </Text>
          <Button label="Check setup status" onPress={() => void check()} />
          {status?.status === 'completed' && status.resultChannelId ? (
            <Button
              label="Disconnect synthetic channel"
              onPress={() => void disconnect()}
              variant="secondary"
            />
          ) : null}
          {canRestart ? (
            <Button
              label="Start another attempt"
              onPress={() => {
                const visit = activeVisit();
                if (phase.kind === 'attempt' && visit) {
                  update(visit, { kind: 'idle', reconnectChannelId: phase.reconnectChannelId });
                }
              }}
              variant="secondary"
            />
          ) : null}
        </>
      ) : null}
      {phase.kind === 'starting' || phase.kind === 'checking' || phase.kind === 'disconnecting' ? (
        <Text accessibilityLiveRegion="polite" variant="body">
          Waiting for the server…
        </Text>
      ) : null}
      {phase.kind === 'disconnected' ? (
        <Banner tone="success">
          <Text variant="body">Synthetic channel disconnected.</Text>
        </Banner>
      ) : null}
      {phase.kind === 'refused' || phase.kind === 'unconfirmed' ? (
        <Banner tone="error">
          <Text variant="body">
            {phase.kind === 'refused'
              ? 'This visit no longer has access.'
              : 'The outcome is unconfirmed. No further writes are allowed in this visit.'}
          </Text>
        </Banner>
      ) : null}
    </View>
  );
}
