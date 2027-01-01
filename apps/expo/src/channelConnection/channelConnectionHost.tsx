import { Banner, Button, Text, useScreenSize } from '@repo/ui';
import { useCallback, useState } from 'react';
import { Platform, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { InboxSetupRoute } from '@/inboxSetup/inboxSetupRoute';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { ChannelStatusCards } from './channelStatusCards';
import { channelConnectionStrings as strings } from './strings';
import type { SyntheticChannelKey, SyntheticChannelRenderers } from './types';
import { useChannelManageAuthority } from './useChannelManageAuthority';
import { useChannelReadinessReader } from './useChannelReadinessReader';
import { useRetiringSignal } from './useRetiringSignal';
import {
  canManageChannels,
  isAccessRefusal,
  isChannelSessionCoherent,
  resolveChannelConnectionView,
} from './utils';

const SYNTHETIC_ORDER: readonly SyntheticChannelKey[] = ['whatsapp', 'instagram'];

export type ChannelConnectionHostProps = {
  /** Staged synthetic lifecycles. Absent (the default) means off: nothing synthetic is mounted or requested. */
  synthetic?: SyntheticChannelRenderers;
};

/** A plain notice for a state in which nothing private is shown. */
function Notice({
  testID,
  title,
  body,
  tone = 'info',
  onRetry,
}: {
  testID: string;
  title: string;
  body: string;
  tone?: 'info' | 'error';
  onRetry?: () => void;
}) {
  return (
    <View className="gap-3" testID={testID}>
      <Text accessibilityRole="header" variant="heading">
        {title}
      </Text>
      <Banner tone={tone}>
        <Text variant="body">{body}</Text>
      </Banner>
      {onRetry ? <Button label={strings.retry} onPress={onRetry} variant="secondary" /> : null}
    </View>
  );
}

/** Retains actual refusals for the exact identity that opened the request, not a successor render. */
function useChannelAccessRefusal(identityKey: string | null) {
  const [refusedKeys, setRefusedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const accessRefused = identityKey !== null && refusedKeys.has(identityKey);
  const latchAccessRefusal = useCallback(() => {
    if (identityKey !== null) {
      setRefusedKeys((previous) =>
        previous.has(identityKey) ? previous : new Set([...previous, identityKey])
      );
    }
  }, [identityKey]);
  return { accessRefused, latchAccessRefusal };
}

/**
 * Channel connection and read-only readiness for the selected workspace, bound to the current session, settled selection,
 * canonical member proof and browser connection. It connects nothing: connecting is shown as not available, Meta approval is
 * never shown as verified, and a synthetic lifecycle appears only when the caller injects one.
 */
export function ChannelConnectionHost({ synthetic }: ChannelConnectionHostProps) {
  const session = authClient.useSession();
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const isWide = useScreenSize() === 'laptop';
  const sessionCoherent = isChannelSessionCoherent(session);
  const userId = session.data?.user.id;
  const sessionId = session.data?.session?.id;
  const permissions = selectedWorkspace?.permissions ?? [];
  const canManage = canManageChannels(permissions);
  const identityKey =
    sessionCoherent && isSelectionReady && selectedWorkspace && userId && sessionId
      ? JSON.stringify([userId, sessionId, selectedWorkspace.id, [...permissions].sort()])
      : null;
  const { accessRefused, latchAccessRefusal } = useChannelAccessRefusal(identityKey);
  const reader = useChannelReadinessReader(latchAccessRefusal);
  const isWebPlatform = Platform.OS === 'web';
  const { authority, error, isPending, refresh } = useChannelManageAuthority({
    enabled: identityKey !== null && canManage && isWebPlatform && !accessRefused,
    onAccessRefused: latchAccessRefusal,
  });
  const view = resolveChannelConnectionView({
    sessionCoherent,
    selectionReady: isSelectionReady,
    hasWorkspace: Boolean(selectedWorkspace),
    canManage,
    isWebPlatform,
    accessRefused: accessRefused || isAccessRefusal(error),
    accessFailed: Boolean(error) && !isPending,
  });
  const capability =
    view === 'ready' && authority.isCurrent(authority.capability) ? authority.capability : null;
  const scopeKey =
    capability && identityKey ? JSON.stringify([identityKey, capability.memberId]) : null;
  const authSignal = useRetiringSignal(scopeKey);
  const retryAccess = useCallback(() => void refresh(), [refresh]);

  let body;
  if (view === 'loading') {
    body = (
      <Text accessibilityRole="progressbar" testID="channel-connection-loading" variant="body">
        {strings.loading}
      </Text>
    );
  } else if (view === 'noAccess') {
    body = (
      <Notice
        body={strings.noAccessBody}
        testID="channel-connection-no-access"
        title={strings.noAccessTitle}
      />
    );
  } else if (view === 'accessUnconfirmed') {
    body = (
      <Notice
        body={strings.accessUnconfirmedBody}
        onRetry={retryAccess}
        testID="channel-connection-access-unconfirmed"
        title={strings.accessUnconfirmedTitle}
        tone="error"
      />
    );
  } else if (view === 'unsupportedPlatform') {
    body = (
      <Notice
        body={strings.unsupportedPlatformBody}
        testID="channel-connection-unsupported-platform"
        title={strings.unsupportedPlatformTitle}
      />
    );
  } else {
    body = null;
  }

  const showChannels = (view === 'ready' && capability !== null) || view === 'unsupportedPlatform';
  const syntheticScope =
    view === 'ready' && capability && userId && scopeKey && authSignal
      ? {
          workspaceId: capability.workspaceId,
          memberId: capability.memberId,
          actorUserId: userId,
          permissions: capability.permissions,
          authSignal,
        }
      : null;
  const syntheticSlots = syntheticScope
    ? SYNTHETIC_ORDER.flatMap((key) => {
        const render = synthetic?.[key];
        return render ? [{ key, node: render(syntheticScope) }] : [];
      })
    : [];

  return (
    <View className="min-h-0 flex-1 bg-background" testID="channel-connection">
      <View className={isWide ? 'gap-4 p-6' : 'gap-4 p-4'}>
        <Text accessibilityRole="header" variant={isWide ? 'display' : 'heading'}>
          {strings.title}
        </Text>
        {showChannels ? (
          <>
            <Text className="text-muted-foreground" variant="body">
              {strings.intro}
            </Text>
            <ChannelStatusCards isWide={isWide} />
            <Banner tone="info">
              <Text testID="channel-approval-note" variant="body">
                {strings.approvalNote}
              </Text>
            </Banner>
          </>
        ) : null}
        {body}
        {syntheticSlots.length > 0 ? (
          <View className="gap-3" key={scopeKey} testID="channel-synthetic-slots">
            <Text accessibilityRole="header" variant="title">
              {strings.syntheticHeading}
            </Text>
            {syntheticSlots.map((slot) => (
              <View key={slot.key}>{slot.node}</View>
            ))}
          </View>
        ) : null}
      </View>
      {view === 'ready' ? (
        <View className="min-h-0 flex-1" testID="channel-readiness">
          <InboxSetupRoute memberAuthority={authority} reader={reader} />
        </View>
      ) : null}
    </View>
  );
}
