import { AI_COPILOT_TEXT_MAX_LENGTH } from '@repo/contracts';
import { Button, Text, TextInput } from '@repo/ui';
import { useState } from 'react';
import { View } from 'react-native';

import { CopyFeedbackNotice } from './copyFeedbackNotice';
import { AI_COPILOT_STRINGS } from './constants';
import type { CopyText } from './types';
import { useCopyFeedback } from './useCopyFeedback';

type ReplyReviewProps = {
  suggestion: string;
  copyText: CopyText;
  onReject: () => void;
};

/** Lets the seller edit, copy or reject a suggested reply. There is no send control: the seller pastes it. */
export function ReplyReview({ suggestion, copyText, onReject }: ReplyReviewProps) {
  const [text, setText] = useState(suggestion);
  const { outcome, copy } = useCopyFeedback(copyText);
  const edited = text !== suggestion;
  const empty = text.trim().length === 0;

  return (
    <View className="gap-3">
      <Text variant="label">{AI_COPILOT_STRINGS.REPLY_LABEL}</Text>
      <TextInput
        accessibilityLabel={AI_COPILOT_STRINGS.REPLY_LABEL}
        multiline
        numberOfLines={5}
        maxLength={AI_COPILOT_TEXT_MAX_LENGTH}
        value={text}
        onChangeText={setText}
        className="min-h-28 web:lg:min-h-24"
      />
      {edited ? (
        <Text className="text-muted-foreground" variant="caption">
          {AI_COPILOT_STRINGS.REPLY_EDITED}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={AI_COPILOT_STRINGS.COPY_REPLY}
          disabled={empty}
          onPress={() => void copy(text.trim())}
        />
        {edited ? (
          <Button
            label={AI_COPILOT_STRINGS.RESET}
            variant="secondary"
            onPress={() => setText(suggestion)}
          />
        ) : null}
        <Button label={AI_COPILOT_STRINGS.REJECT} variant="ghost" onPress={onReject} />
      </View>
      <CopyFeedbackNotice outcome={outcome} />
    </View>
  );
}
