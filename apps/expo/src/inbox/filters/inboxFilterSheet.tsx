import { BottomSheet, Button, FormField, Text, TextInput } from '@repo/ui';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { InboxChannelFilterField, resolveChannelForApply } from '../channelRoster';
import type { InboxChannelRosterView } from '../channelRoster';
import { INBOX_DATE_FIELD_MAX_LENGTH, INBOX_FILTER_STRINGS } from './constants';
import type { InboxFilterDraft, InboxFilterErrors, InboxFilterValue } from './types';
import { draftFromInboxFilter, validateInboxFilterDraft } from './utils';

export type InboxFilterSheetProps = {
  visible: boolean;
  value: InboxFilterValue;
  /** Hands over a valid filter with a check, made at dispatch, that the draft and roster it came from are still current. */
  onApply: (value: InboxFilterValue, stillValid: () => boolean) => void;
  onReset: () => void;
  onClose: () => void;
  /** The channel roster read for this visit; without it the sheet edits dates only and keeps the applied channel. */
  roster?: InboxChannelRosterView;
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
}: InboxFilterSheetProps) {
  const { bottom: bottomInset } = useSafeAreaInsets();
  const [draft, setDraft] = useState<InboxFilterDraft>(() => draftFromInboxFilter(value));
  const [errors, setErrors] = useState<InboxFilterErrors>({});
  const [channelId, setChannelId] = useState<string | undefined>(value.channelId);
  // This opening's roster read when the sheet mounted: the choices are trusted only from a settled read made after it.
  const [openingToken] = useState(() => roster?.token);
  // The latest draft and a counter that rises synchronously with every edit, so a handler kept from an earlier edit can be told.
  const latest = useRef({
    draft: draftFromInboxFilter(value),
    channelId: value.channelId,
    edits: 0,
  });
  const [renderedEdits, setRenderedEdits] = useState(0);
  // A roster token counts only when it comes from a read after the sheet opened; otherwise the choices are still loading.
  const freshToken = (token: number | undefined) =>
    token !== undefined && token !== openingToken ? token : undefined;
  const rosterToken = freshToken(roster?.token);
  const shownRoster: InboxChannelRosterView | undefined =
    roster && (roster.status === 'ready' || roster.status === 'empty') && rosterToken === undefined
      ? { ...roster, status: 'loading' }
      : roster;
  // Records one edit: the latest values move at once and the counter rises, so older handlers stop applying.
  const commitEdit = (next: Partial<Pick<typeof latest.current, 'draft' | 'channelId'>>) => {
    latest.current = { ...latest.current, ...next, edits: latest.current.edits + 1 };
    setRenderedEdits(latest.current.edits);
  };
  // Validates the typed dates and hands a valid filter to the owner; invalid text stays on screen with its message. A handler made
  // for an earlier edit or an earlier roster read does nothing, and it applies the latest draft against the settled roster.
  const stampedEdits = renderedEdits;
  // This render is still the current draft revision: no later edit has been made.
  const isCurrentRevision = () => stampedEdits === latest.current.edits;
  const stillValid = () =>
    isCurrentRevision() && (!roster || freshToken(roster.currentToken()) === rosterToken);
  const applyDraft = () => {
    if (!stillValid()) return;
    const result = validateInboxFilterDraft(latest.current.draft, value);
    if (result.ok) {
      const channel = shownRoster
        ? resolveChannelForApply({
            draft: latest.current.channelId,
            applied: value.channelId,
            status: shownRoster.status,
            channels: shownRoster.channels,
          })
        : { ok: true as const, channelId: value.channelId };
      if (!channel.ok) return;
      setErrors({});
      onApply({ ...result.value, channelId: channel.channelId }, stillValid);
    } else {
      setErrors(result.errors);
    }
  };
  // Edits one field and clears only that field's stale message; a handler from an earlier draft revision changes nothing.
  const editField = (field: keyof InboxFilterDraft, text: string) => {
    if (!isCurrentRevision()) return;
    commitEdit({ draft: { ...latest.current.draft, [field]: text } });
    setDraft(latest.current.draft);
    setErrors((current) => ({ ...current, [field]: undefined }));
  };
  // Chooses a channel (or all channels) from the settled roster. It is allowed only while this render's choices still come from the
  // live settled read (never during a refetch, offline or after the roster moved on) and no later edit was made, All channels included.
  const chooseChannel = (next: string | undefined) => {
    if (rosterToken === undefined || !stillValid()) return;
    commitEdit({ channelId: next });
    setChannelId(next);
  };
  return (
    <BottomSheet
      isOpen={visible}
      onClose={onClose}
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
          <Button variant="secondary" label={INBOX_FILTER_STRINGS.reset} onPress={onReset} />
          <Button label={INBOX_FILTER_STRINGS.apply} onPress={applyDraft} />
        </View>
      </View>
    </BottomSheet>
  );
}
