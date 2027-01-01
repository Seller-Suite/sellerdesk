import { BottomSheet, Button, FormField, Text, TextInput } from '@repo/ui';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { InboxChannelFilterField, resolveChannelForApply } from '../channelRoster';
import type { InboxChannelRosterView } from '../channelRoster';
import { INBOX_DATE_FIELD_MAX_LENGTH, INBOX_FILTER_STRINGS } from './constants';
import { createInboxFilterEditorMemory, type InboxFilterEditorMemory } from './filterMemory';
import type { InboxFilterDraft, InboxFilterValue } from './types';
import { validateInboxFilterDraft } from './utils';

export type InboxFilterSheetProps = {
  visible: boolean;
  value: InboxFilterValue;
  /** Hands over a valid filter with a check, made at dispatch, that the draft and roster it came from are still current. */
  onApply: (value: InboxFilterValue, stillValid: () => boolean) => void;
  onReset: () => void;
  onClose: () => void;
  /** The channel roster read for this visit; without it the sheet edits dates only and keeps the applied channel. */
  roster?: InboxChannelRosterView;
  editor?: InboxFilterEditorMemory;
  isOpeningCurrent?: () => boolean;
};

/**
 * Edits the supported secondary filters: a channel chosen from the server's channel roster, a from date and a before date.
 * Typed dates are checked inline and applied only when valid; a channel is applied only when the current roster contains it.
 */
export function InboxFilterSheet({
  visible,
  value,
  onApply,
  onReset,
  onClose,
  roster,
  editor,
  isOpeningCurrent,
}: InboxFilterSheetProps) {
  const { bottom: bottomInset } = useSafeAreaInsets();
  const [local] = useState(() => createInboxFilterEditorMemory(value));
  const memory = editor ?? local;
  const snapshot = useSyncExternalStore(memory.subscribe, memory.getSnapshot, memory.getSnapshot);
  const { draft, channelId, errors } = snapshot;
  const [openingToken] = useState(() => roster?.token);
  const renderToken = {};
  const registration = useRef<object | null>(null);
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      if (registration.current === renderToken) registration.current = null;
    };
  });
  // A roster token counts only when it comes from a read after the sheet opened; otherwise the choices are still loading.
  const freshToken = (token: number | undefined) =>
    token !== undefined && token !== openingToken ? token : undefined;
  const rosterToken = freshToken(roster?.token);
  const shownRoster: InboxChannelRosterView | undefined =
    roster && (roster.status === 'ready' || roster.status === 'empty') && rosterToken === undefined
      ? { ...roster, status: 'loading' }
      : roster;
  // A retained callback must still belong to this exact mounted render, draft and local authority.
  const isCurrentRevision = () =>
    registration.current === renderToken &&
    memory.getSnapshot() === snapshot &&
    (isOpeningCurrent?.() ?? true);
  const stillValid = () =>
    isCurrentRevision() && (!roster || freshToken(roster.currentToken()) === rosterToken);
  const applyDraft = () => {
    if (!stillValid()) return;
    const result = validateInboxFilterDraft(snapshot.draft, value);
    if (result.ok) {
      const channel = shownRoster
        ? resolveChannelForApply({
            draft: snapshot.channelId,
            applied: value.channelId,
            status: shownRoster.status,
            channels: shownRoster.channels,
          })
        : { ok: true as const, channelId: value.channelId };
      if (!channel.ok) return;
      onApply({ ...result.value, channelId: channel.channelId }, stillValid);
    } else {
      memory.update(snapshot, { ...snapshot, errors: result.errors });
    }
  };
  // Edits one field and clears only that field's stale message; a handler from an earlier draft revision changes nothing.
  const editField = (field: keyof InboxFilterDraft, text: string) => {
    if (!isCurrentRevision()) return;
    memory.update(snapshot, {
      ...snapshot,
      draft: { ...snapshot.draft, [field]: text },
      errors: { ...snapshot.errors, [field]: undefined },
    });
  };
  // Chooses a channel (or all channels) from the settled roster. It is allowed only while this render's choices still come from the
  // live settled read (never during a refetch, offline or after the roster moved on) and no later edit was made, All channels included.
  const chooseChannel = (next: string | undefined) => {
    if (rosterToken === undefined || !stillValid()) return;
    memory.update(snapshot, { ...snapshot, channelId: next });
  };
  return (
    <BottomSheet
      isOpen={visible}
      onClose={() => {
        if (isCurrentRevision()) onClose();
      }}
      title={INBOX_FILTER_STRINGS.sheetTitle}
      closeLabel={INBOX_FILTER_STRINGS.closeLabel}
      bottomInset={bottomInset}
    >
      <View className="gap-4">
        <Text className="text-muted-foreground">{INBOX_FILTER_STRINGS.intro}</Text>
        {shownRoster ? (
          <InboxChannelFilterField
            roster={shownRoster}
            value={channelId}
            onChange={chooseChannel}
          />
        ) : null}
        <FormField
          label={INBOX_FILTER_STRINGS.fromLabel}
          error={errors.from}
          hint={INBOX_FILTER_STRINGS.dateHint}
        >
          <TextInput
            value={draft.from}
            onChangeText={(text) => editField('from', text)}
            placeholder={INBOX_FILTER_STRINGS.datePlaceholder}
            maxLength={INBOX_DATE_FIELD_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            returnKeyType="done"
            onSubmitEditing={applyDraft}
          />
        </FormField>
        <FormField
          label={INBOX_FILTER_STRINGS.toLabel}
          error={errors.to}
          hint={INBOX_FILTER_STRINGS.dateHint}
        >
          <TextInput
            value={draft.to}
            onChangeText={(text) => editField('to', text)}
            placeholder={INBOX_FILTER_STRINGS.datePlaceholder}
            maxLength={INBOX_DATE_FIELD_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            returnKeyType="done"
            onSubmitEditing={applyDraft}
          />
        </FormField>
        <View className="flex-row flex-wrap gap-3">
          <Button
            variant="secondary"
            label={INBOX_FILTER_STRINGS.reset}
            onPress={() => {
              if (isCurrentRevision()) onReset();
            }}
          />
          <Button label={INBOX_FILTER_STRINGS.apply} onPress={applyDraft} />
        </View>
      </View>
    </BottomSheet>
  );
}
