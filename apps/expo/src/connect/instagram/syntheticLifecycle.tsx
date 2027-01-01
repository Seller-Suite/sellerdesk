import type { ConnectAttemptStatus } from '@repo/contracts';
import { Banner, Button, Text } from '@repo/ui';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { REFUSED_PHASE, WIDE_LAYOUT_MIN_WIDTH } from './constants';
import { instagramConnectStrings as strings } from './strings';
import type { InstagramConnectPort, InstagramPhase, SyntheticInstagramConnectProps } from './types';
import {
  canManageInstagram,
  classifyFailure,
  createIdlePhase,
  describeAttempt,
  describeChannel,
  isReconnectable,
  isRestartable,
  parseAttemptStatus,
  parseStartResult,
  parseTrustedSetupOrigin,
} from './utils';

export type { SyntheticInstagramConnectProps } from './types';

/** Why nothing may be requested right now; the card shows a notice instead and keeps its latch. */
type Blocked = 'disabled' | 'denied' | 'unavailable' | null;

/** One request in flight: retired by aborting it, after which its answer is never applied. */
type Flight = { controller: AbortController };

/** Everything a press or an answer may use from the latest committed render. */
type Live = {
  /** The committed configuration generation; a handler rendered under another one is stale. */
  config: object;
  authSignal: AbortSignal;
  port: InstagramConnectPort;
  openSyntheticSetup: (setupUrl: string) => void;
  trustedOrigin: string | null;
  blocked: Blocked;
  canStart: boolean;
  reconnectChannelId: string | undefined;
};

/** Shows a one-line notice in place of the card; used when nothing may be requested or shown. */
function Notice({ testID, title, body }: { testID: string; title?: string; body: string }) {
  return (
    <View className="gap-2" testID={testID}>
      {title ? (
        <Text accessibilityRole="header" variant="heading">
          {title}
        </Text>
      ) : null}
      <Banner tone="info">{body}</Banner>
    </View>
  );
}

/**
 * Staged synthetic-only Instagram connection card. It is off unless `enabled`, makes no request for
 * a member without `channels.manage`, and never opens a real Instagram login: the injected port and
 * launcher are the only reach. An attempt result describes that attempt, not the channel's health.
 * The opening is one workspace, member, actor and channel. Inside it, a start that cannot be
 * confirmed and a refusal stay latched, whatever happens to the port, launcher or auth signal.
 */
export function SyntheticInstagramConnect(props: SyntheticInstagramConnectProps) {
  const { enabled = false, scope, port, channel, openSyntheticSetup } = props;
  const trustedOrigin = parseTrustedSetupOrigin(port.trustedSetupOrigin);
  const blocked: Blocked = !enabled
    ? 'disabled'
    : !canManageInstagram(scope.permissions)
      ? 'denied'
      : trustedOrigin === null
        ? 'unavailable'
        : null;
  return (
    <ScopedConnect
      key={JSON.stringify([
        scope.workspaceId,
        scope.memberId,
        scope.actorUserId,
        channel?.channelId,
      ])}
      authSignal={scope.authSignal}
      blocked={blocked}
      channel={channel}
      openSyntheticSetup={openSyntheticSetup}
      port={port}
      trustedOrigin={trustedOrigin}
      workspaceId={scope.workspaceId}
    />
  );
}

type ScopedProps = {
  workspaceId: string;
  trustedOrigin: string | null;
  blocked: Blocked;
  authSignal: AbortSignal;
  port: InstagramConnectPort;
  channel: SyntheticInstagramConnectProps['channel'];
  openSyntheticSetup: (setupUrl: string) => void;
};

/** The notice shown while blocked. */
function BlockedNotice({ blocked }: { blocked: Exclude<Blocked, null> }) {
  if (blocked === 'disabled') {
    return <Notice body={strings.notEnabled} testID="instagram-connect-disabled" />;
  }
  if (blocked === 'denied') {
    return (
      <Notice
        body={strings.deniedBody}
        testID="instagram-connect-denied"
        title={strings.deniedTitle}
      />
    );
  }
  return <Notice body={strings.unavailable} testID="instagram-connect-unavailable" />;
}

/** One opening for one workspace, actor and channel; its phase outlives every callback identity. */
function ScopedConnect({
  workspaceId,
  trustedOrigin,
  blocked,
  authSignal,
  port,
  channel,
  openSyntheticSetup,
}: ScopedProps) {
  const { width } = useWindowDimensions();
  const isWide = width >= WIDE_LAYOUT_MIN_WIDTH;
  const reconnectChannelId = isReconnectable(channel) ? channel?.channelId : undefined;
  const canStart = channel === undefined || reconnectChannelId !== undefined;
  const [phase, setPhase] = useState<InstagramPhase>(
    authSignal.aborted ? REFUSED_PHASE : createIdlePhase()
  );
  // The phase as of the latest transition, so two quick presses cannot both see the same phase.
  const phaseRef = useRef<InstagramPhase>(phase);
  const flight = useRef<Flight | null>(null);
  // Whether this mounted opening still owns its callbacks; a retained handler from an unmounted one never acts.
  const owner = useRef({ committed: false });
  // One object per distinct port, launcher, origin, permission, channel state and auth signal. A handler
  // rendered under an earlier one can never borrow the authority of a later one, even after it is restored.
  const config = useMemo<object>(
    () => ({}),
    // The values are the identity; they are not read inside.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      authSignal,
      port,
      openSyntheticSetup,
      trustedOrigin,
      blocked,
      canStart,
      reconnectChannelId,
      channel?.state,
    ]
  );
  const live = useRef<Live>({
    config,
    authSignal,
    port,
    openSyntheticSetup,
    trustedOrigin,
    blocked,
    canStart,
    reconnectChannelId,
  });

  /** Whether a press or an answer may still act: this opening is mounted, its auth is live and nothing blocks it. */
  const canDispatch = (renderedConfig: object) =>
    owner.current.committed &&
    live.current.config === renderedConfig &&
    !live.current.authSignal.aborted &&
    !live.current.blocked;

  /** Moves the opening to its next phase. */
  const transition = (next: InstagramPhase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  /**
   * Retires whatever is in flight without clearing what it leaves unknown: a start that may have
   * reached the server becomes unconfirmed, and an interrupted read returns to its last result.
   */
  const retireFlight = () => {
    const pending = flight.current;
    if (!pending) return;
    flight.current = null;
    pending.controller.abort();
    const previous = phaseRef.current;
    if (previous.kind === 'starting') transition({ kind: 'unconfirmed' });
    else if (previous.kind === 'checking') transition({ ...previous, kind: 'attempt' });
  };

  // Ownership belongs to one committed mount; unmounting, including A → B → A, revokes every retained handler.
  useLayoutEffect(() => {
    const mounted = owner.current;
    mounted.committed = true;
    return () => {
      mounted.committed = false;
    };
  }, []);

  // A new port, launcher, origin, permission or channel state retires the old ones; the latch stays.
  useLayoutEffect(() => {
    live.current = {
      config,
      authSignal,
      port,
      openSyntheticSetup,
      trustedOrigin,
      blocked,
      canStart,
      reconnectChannelId,
    };
    return retireFlight;
    // `retireFlight` only touches refs and stable state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    config,
    authSignal,
    port,
    openSyntheticSetup,
    trustedOrigin,
    blocked,
    canStart,
    reconnectChannelId,
    channel?.state,
  ]);

  // A retired auth signal refuses the opening for good; a replacement signal does not lift that.
  useLayoutEffect(() => {
    const refuse = () => {
      const pending = flight.current;
      flight.current = null;
      pending?.controller.abort();
      transition(REFUSED_PHASE);
    };
    if (authSignal.aborted) {
      if (phaseRef.current.kind !== 'refused') refuse();
      return undefined;
    }
    authSignal.addEventListener('abort', refuse);
    return () => {
      authSignal.removeEventListener('abort', refuse);
      retireFlight();
    };
    // `refuse` and `retireFlight` only touch refs and stable state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authSignal]);

  /** Starts one attempt and opens its setup page once; a start that is not refused is never repeated. */
  async function start(renderedPhase: InstagramPhase, renderedConfig: object) {
    const { port: livePort, trustedOrigin: origin } = live.current;
    // Only the exact idle phase and configuration this press was rendered for may start.
    if (!canDispatch(renderedConfig) || phaseRef.current !== renderedPhase) return;
    if (phaseRef.current.kind !== 'idle' || flight.current || !origin) return;
    if (!live.current.canStart) return;
    const requested = live.current.reconnectChannelId;
    const mine: Flight = { controller: new AbortController() };
    flight.current = mine;
    transition({ kind: 'starting' });
    try {
      const raw = await livePort.startAttempt(
        {
          workspaceId,
          returnTarget: 'web',
          ...(requested ? { reconnectChannelId: requested } : {}),
        },
        { signal: mine.controller.signal }
      );
      if (flight.current !== mine || !canDispatch(renderedConfig)) return;
      const { attemptId, setupUrl } = parseStartResult(raw, workspaceId, origin);
      flight.current = null;
      // Keep only the attempt identity. Check its status even if opening fails; never reopen the ticket.
      transition({ kind: 'attempt', attemptId, reconnectChannelId: requested });
      try {
        live.current.openSyntheticSetup(setupUrl);
      } catch {
        // Navigation may already have happened; the status read is the safe recovery path.
      }
    } catch (error) {
      if (flight.current !== mine || !owner.current.committed) return;
      flight.current = null;
      // Any failure that is not an explicit refusal may have followed a server-side ticket.
      transition(classifyFailure(error) === 'refused' ? REFUSED_PHASE : { kind: 'unconfirmed' });
    }
  }

  /** Reads the attempt once, on request; a failed read keeps the last verified result and allows another. */
  async function check(captured: { attemptId: string }, renderedConfig: object) {
    const current = phaseRef.current;
    if (!canDispatch(renderedConfig) || current.kind !== 'attempt' || flight.current) return;
    // A press rendered for an earlier attempt never reads a newer one.
    if (current.attemptId !== captured.attemptId) return;
    const { attemptId, reconnectChannelId: requested, status: previous } = current;
    const mine: Flight = { controller: new AbortController() };
    flight.current = mine;
    transition({ kind: 'checking', attemptId, reconnectChannelId: requested, status: previous });
    try {
      const raw = await live.current.port.readAttempt(workspaceId, attemptId, {
        signal: mine.controller.signal,
      });
      if (flight.current !== mine || !canDispatch(renderedConfig)) return;
      const status = parseAttemptStatus(raw, attemptId, requested);
      flight.current = null;
      transition({ kind: 'attempt', attemptId, reconnectChannelId: requested, status });
    } catch (error) {
      if (flight.current !== mine || !owner.current.committed) return;
      flight.current = null;
      const failure = classifyFailure(error);
      transition(
        failure === 'refused'
          ? REFUSED_PHASE
          : {
              kind: 'attempt',
              attemptId,
              reconnectChannelId: requested,
              status: previous,
              checkProblem: failure === 'other' ? 'failed' : failure,
            }
      );
    }
  }

  /** Returns to idle only from exactly the finished attempt result this press was rendered for. */
  function restart(
    captured: { attemptId: string; status?: ConnectAttemptStatus },
    renderedConfig: object
  ) {
    const current = phaseRef.current;
    if (!canDispatch(renderedConfig) || flight.current || current.kind !== 'attempt') return;
    if (current.attemptId !== captured.attemptId || current.status !== captured.status) return;
    if (!isRestartable(current.status) || !live.current.canStart) return;
    transition(createIdlePhase());
  }

  if (phase.kind === 'refused') {
    return <Notice body={strings.noAccess} testID="instagram-connect-refused" />;
  }
  if (blocked) return <BlockedNotice blocked={blocked} />;

  const attempt = phase.kind === 'attempt' || phase.kind === 'checking' ? phase : null;
  const status = attempt?.status;
  const channelLine = describeChannel(channel);
  const offerStart = phase.kind === 'idle' && canStart;
  const busy = phase.kind === 'starting' || phase.kind === 'checking';
  const checkProblem = phase.kind === 'attempt' ? phase.checkProblem : undefined;

  return (
    <View
      className={isWide ? 'flex-row items-start gap-6' : 'gap-4'}
      testID={isWide ? 'instagram-connect-wide' : 'instagram-connect-compact'}
    >
      <View className="flex-1 gap-2">
        <Text accessibilityRole="header" variant="heading">
          {strings.title}
        </Text>
        <Text variant="body">{strings.subtitle}</Text>
        <Text variant="caption">{strings.stagedNote}</Text>
        {channelLine ? <Banner tone="info">{channelLine}</Banner> : null}
        {reconnectChannelId && phase.kind === 'idle' ? (
          <Text variant="caption">{strings.reconnectHint}</Text>
        ) : null}
        {attempt ? (
          <Text accessibilityLiveRegion="polite" variant="body">
            {describeAttempt(status)}
          </Text>
        ) : null}
        {busy ? (
          <Text accessibilityLiveRegion="polite" variant="body">
            {phase.kind === 'starting' ? strings.starting : strings.checking}
          </Text>
        ) : null}
        {phase.kind === 'unconfirmed' ? (
          <Banner tone="error">{strings.startUnconfirmed}</Banner>
        ) : null}
        {checkProblem ? (
          <Banner tone="error">
            {checkProblem === 'offline'
              ? strings.checkOffline
              : checkProblem === 'invalid'
                ? strings.checkInvalid
                : strings.checkFailed}
          </Banner>
        ) : null}
      </View>
      <View className={isWide ? 'w-64 gap-2' : 'gap-2'}>
        {offerStart ? (
          <Button
            label={reconnectChannelId ? strings.reconnect : strings.start}
            onPress={() => void start(phase, config)}
          />
        ) : null}
        {phase.kind === 'attempt' || phase.kind === 'checking' ? (
          <Button
            disabled={phase.kind === 'checking'}
            label={strings.checkStatus}
            onPress={() => void check(phase, config)}
          />
        ) : null}
        {phase.kind === 'attempt' && isRestartable(status) ? (
          <Button
            label={strings.startAgain}
            onPress={() => restart(phase, config)}
            variant="secondary"
          />
        ) : null}
      </View>
    </View>
  );
}
