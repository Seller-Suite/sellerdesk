import { Button, Text } from '@repo/ui';
import { View } from 'react-native';

import { MESSAGES } from './constants';
import type { CustomerNotesViewState } from './types';

type Props = {
  state: CustomerNotesViewState;
  onRetry?: () => void;
  onNext?: () => void;
  onNewest?: () => void;
};

/** Responsive read-only section: one bounded page at a time, no note editing or author identity. */
export function CustomerNotesPanel({ state, onRetry, onNext, onNewest }: Props) {
  return (
    <View className="w-full min-w-0 gap-3" accessibilityLabel={MESSAGES.title}>
      <Text variant="title">{MESSAGES.title}</Text>
      {state.kind === 'loading' ? (
        <Text accessibilityRole="progressbar" accessibilityLiveRegion="polite">
          {MESSAGES.loading}
        </Text>
      ) : state.kind === 'denied' ? (
        <Text accessibilityRole="alert">{MESSAGES.denied}</Text>
      ) : state.kind === 'unavailable' ? (
        <Text>{MESSAGES.unavailable}</Text>
      ) : state.kind === 'failed' ? (
        <View className="gap-2">
          <Text accessibilityRole="alert">{MESSAGES.failed}</Text>
          {onRetry ? <Button label={MESSAGES.retry} variant="secondary" onPress={onRetry} /> : null}
        </View>
      ) : (
        <View className="gap-2">
          {state.page.items.length === 0 ? (
            <Text>{state.cursor ? MESSAGES.emptyPage : MESSAGES.empty}</Text>
          ) : null}
          {state.page.items.map((note) => (
            <View key={note.id} className="min-w-0 gap-1 rounded-lg border border-border p-3">
              <Text>{note.body}</Text>
              <Text variant="caption" className="text-muted-foreground">
                {new Date(note.createdAt).toLocaleString()}
              </Text>
            </View>
          ))}
          <View className="flex-row flex-wrap gap-2">
            {state.cursor && onNewest ? (
              <Button label={MESSAGES.newest} variant="secondary" onPress={onNewest} />
            ) : null}
            {state.page.nextCursor && onNext ? (
              <Button label={MESSAGES.next} variant="secondary" onPress={onNext} />
            ) : null}
          </View>
        </View>
      )}
    </View>
  );
}
