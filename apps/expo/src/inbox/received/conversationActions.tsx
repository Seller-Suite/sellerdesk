import { Button, Text } from '@repo/ui';
import { View } from 'react-native';

import { receivedStrings } from './strings';
import type { ConversationAction } from './types';

type ConversationActionsProps = {
  // The conversation's status as the server last said it; only open, pending and resolved have a supported action.
  status: string;
  pendingAction: ConversationAction | undefined;
  failed: boolean;
  onAction: (action: ConversationAction) => void;
};

// The seller's actions on one open conversation: resolve or reopen according to its status, and mark it unread. Each sends the
// action alone and waits for the server before anything changes on screen; a failure says so and leaves the conversation as it was.
export function ConversationActions({
  status,
  pendingAction,
  failed,
  onAction,
}: ConversationActionsProps) {
  const busy = pendingAction !== undefined;
  const statusAction: ConversationAction | undefined =
    status === 'resolved'
      ? 'reopen'
      : status === 'open' || status === 'pending'
        ? 'resolve'
        : undefined;
  return (
    <View
      accessibilityLabel={receivedStrings.actionsLabel}
      className="gap-2 border-b border-border bg-card px-3 py-2"
      testID="conversation-actions"
    >
      <View className="flex-row flex-wrap items-center gap-2">
        {statusAction ? (
          <Button
            disabled={busy}
            label={receivedStrings[statusAction]}
            loading={pendingAction === statusAction}
            onPress={() => onAction(statusAction)}
            size="sm"
            variant="secondary"
          />
        ) : null}
        <Button
          disabled={busy}
          label={receivedStrings.markUnread}
          loading={pendingAction === 'unread'}
          onPress={() => onAction('unread')}
          size="sm"
          variant="secondary"
        />
      </View>
      {failed ? (
        <Text accessibilityRole="alert" className="text-destructive" variant="caption">
          {receivedStrings.actionFailed}
        </Text>
      ) : null}
    </View>
  );
}
