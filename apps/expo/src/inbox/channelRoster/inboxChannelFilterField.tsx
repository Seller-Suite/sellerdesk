import { Banner, Button, ChannelBadge, Pressable, Text } from '@repo/ui';
import { ScrollView, View } from 'react-native';

import {
  CHANNEL_STATUS_LABELS,
  CHANNEL_TYPE_LABELS,
  INBOX_CHANNEL_ROSTER_STRINGS,
} from './constants';
import type { InboxChannelRosterView } from './types';
import { describeRosterChannel, findRosterChannel } from './utils';

export type InboxChannelFilterFieldProps = {
  roster: Pick<InboxChannelRosterView, 'status' | 'channels' | 'truncated' | 'retry'>;
  /** The chosen channel id, or undefined for all channels. */
  value: string | undefined;
  onChange: (channelId: string | undefined) => void;
};

type OptionProps = {
  /** The whole spoken name of the choice. */
  label: string;
  title: string;
  subtitle?: string;
  checked: boolean;
  onSelect: () => void;
  badge?: 'whatsapp' | 'instagram';
};

// One radio row: a channel badge, the name, and the state, announced as a single choice that is checked or not.
function Option({ label, title, subtitle, checked, onSelect, badge }: OptionProps) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="radio"
      accessibilityState={{ checked }}
      className={`min-h-11 flex-row items-center gap-3 rounded-lg border px-3 py-2 ${
        checked ? 'border-primary bg-accent' : 'border-border bg-card'
      }`}
      onPress={onSelect}
    >
      {badge ? <ChannelBadge type={badge} /> : null}
      <View className="flex-1">
        <Text className="text-foreground">{title}</Text>
        {subtitle ? (
          <Text className="text-muted-foreground" variant="caption">
            {subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * The accessible channel selector of the Inbox filter sheet. It lists All channels and every channel of the roster the server
 * returned, as one radio group, and nothing else: it never offers a channel that was not read from the roster. When the roster is
 * empty it still offers All channels, and when the chosen channel is no longer in the roster it says so and leaves nothing checked,
 * so the seller can clear it. It shows its own loading and error states, so the date fields stay usable while the roster is not.
 */
export function InboxChannelFilterField({ roster, value, onChange }: InboxChannelFilterFieldProps) {
  const { status, channels, truncated, retry } = roster;
  if (status === 'idle') return null;
  const selected = findRosterChannel(channels, value);
  return (
    <View className="gap-2" testID="inbox-channel-filter">
      <Text className="text-foreground" variant="label">
        {INBOX_CHANNEL_ROSTER_STRINGS.label}
      </Text>
      {status === 'loading' ? (
        <Text
          accessibilityLabel={INBOX_CHANNEL_ROSTER_STRINGS.loading}
          accessibilityLiveRegion="polite"
          accessibilityState={{ busy: true }}
          className="text-muted-foreground"
        >
          {INBOX_CHANNEL_ROSTER_STRINGS.loading}
        </Text>
      ) : null}
      {status === 'error' ? (
        <View className="gap-2">
          <Banner tone="error">{INBOX_CHANNEL_ROSTER_STRINGS.loadError}</Banner>
          <Button
            accessibilityLabel={INBOX_CHANNEL_ROSTER_STRINGS.retry}
            label="Retry"
            onPress={retry}
            variant="secondary"
          />
        </View>
      ) : null}
      {status === 'empty' ? (
        <Text className="text-muted-foreground">{INBOX_CHANNEL_ROSTER_STRINGS.empty}</Text>
      ) : null}
      {status === 'ready' || status === 'empty' ? (
        <View className="gap-2">
          {value && !selected ? (
            <Banner tone="info">{INBOX_CHANNEL_ROSTER_STRINGS.unavailable}</Banner>
          ) : null}
          <ScrollView
            accessibilityLabel={INBOX_CHANNEL_ROSTER_STRINGS.groupLabel}
            accessibilityRole="radiogroup"
            className="max-h-64"
          >
            <View className="gap-2">
              <Option
                checked={!value}
                label={INBOX_CHANNEL_ROSTER_STRINGS.all}
                title={INBOX_CHANNEL_ROSTER_STRINGS.all}
                onSelect={() => onChange(undefined)}
              />
              {channels.map((channel) => (
                <Option
                  badge={channel.type}
                  checked={selected?.id === channel.id}
                  key={channel.id}
                  label={describeRosterChannel(channel)}
                  subtitle={`${CHANNEL_TYPE_LABELS[channel.type]}, ${CHANNEL_STATUS_LABELS[channel.status]}`}
                  title={channel.displayName}
                  onSelect={() => onChange(channel.id)}
                />
              ))}
            </View>
          </ScrollView>
          {truncated ? (
            <Text className="text-muted-foreground" variant="caption">
              {INBOX_CHANNEL_ROSTER_STRINGS.truncated(channels.length)}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
