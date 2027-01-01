import { Banner, Box, Button, Text } from '@repo/ui';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { Platform, useWindowDimensions } from 'react-native';

import {
  CHAT_LINKED_ORDER_ACTION_ENABLED,
  CHAT_ORDER_LABELS,
  CHAT_ORDER_WIDE_LAYOUT_MIN_WIDTH,
} from './constants';
import type { ChatLinkedOrderActionProps } from './types';
import { canRetryRefusal, describeRefusal } from './utils';

// The explicit "create an order from this chat" action. Web only and hard-false until durable recovery exists.
// It starts one launch per press, mounts the guarded manual host for that opening, and retires the launch
// when the seller closes it, leaves the conversation or the screen unmounts. It never creates or sends anything.
export function ChatLinkedOrderAction({
  adapter,
  conversationId,
  renderHost,
  enabled = CHAT_LINKED_ORDER_ACTION_ENABLED,
}: ChatLinkedOrderActionProps) {
  const state = useSyncExternalStore(adapter.subscribe, adapter.getState, adapter.getState);
  const { width } = useWindowDimensions();

  // Leaving this conversation or unmounting retires the launch, so nothing bound to it can act later.
  useLayoutEffect(() => () => adapter.close(), [adapter, conversationId, enabled]);

  if (!enabled || Platform.OS !== 'web') return null;
  if (state.view.phase === 'ready' && state.view.conversationId !== conversationId) return null;
  const layout = width >= CHAT_ORDER_WIDE_LAYOUT_MIN_WIDTH ? 'wide' : 'compact';
  const { view } = state;

  if (view.phase === 'refused') {
    return (
      <Box className="gap-2" testID="chat-order-refused">
        <Banner tone="error">{describeRefusal(view.reason)}</Banner>
        <Box className="flex-row gap-2">
          {canRetryRefusal(view.reason) ? (
            <Button
              label={CHAT_ORDER_LABELS.retry}
              variant="secondary"
              onPress={() => adapter.press(conversationId)}
            />
          ) : null}
          <Button label={CHAT_ORDER_LABELS.dismiss} variant="secondary" onPress={adapter.close} />
        </Box>
      </Box>
    );
  }

  if (view.phase === 'idle' || view.phase === 'closed' || !state.openId) {
    return (
      <Button
        testID="chat-order-launch"
        label={CHAT_ORDER_LABELS.launch}
        accessibilityHint={CHAT_ORDER_LABELS.launchHint}
        onPress={() => adapter.press(conversationId)}
      />
    );
  }

  return (
    <Box
      testID={`chat-order-panel-${layout}`}
      className={
        layout === 'wide' ? 'gap-3 rounded-md border border-border bg-card p-4' : 'gap-3 p-3'
      }
    >
      <Box className="flex-row items-center justify-between gap-2">
        <Text variant="title" accessibilityRole="header">
          {CHAT_ORDER_LABELS.panelTitle}
        </Text>
        <Button
          testID="chat-order-close"
          label={CHAT_ORDER_LABELS.close}
          variant="secondary"
          onPress={adapter.close}
        />
      </Box>
      {view.phase === 'ready' ? (
        <Text variant="body" testID="chat-order-linked-customer">
          {CHAT_ORDER_LABELS.linkedCustomer}: {view.customer.displayName}
        </Text>
      ) : (
        <Text variant="body" accessibilityLiveRegion="polite" testID="chat-order-checking">
          {CHAT_ORDER_LABELS.checking}
        </Text>
      )}
      {renderHost({ openId: state.openId, seam: state.seam, onClose: adapter.close })}
    </Box>
  );
}
