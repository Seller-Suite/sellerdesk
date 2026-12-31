import { Button, Text, TextInput } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { CUSTOMER_SEGMENT_MESSAGES, CUSTOMER_SEGMENT_SEARCH_INPUT_MAX_UNITS } from './constants';
import { normalizeSegmentSearch } from './utils';

type Props = {
  /** The selected tag this form belongs to; both callbacks carry it so the owner can refuse a retired form. */
  tagId: string;
  onSubmit: (search: string, tagId: string) => void;
  onClear: (tagId: string) => void;
};

/** One draft and the generation of the input event that produced it. */
type Input = { text: string; generation: number };

/**
 * Collects a search term for one selected tag and applies it only on an explicit submit, never while typing. The
 * owner remounts it per tag. A callback a native control retained from an earlier render, after newer typing (even
 * in the same tick) or after the form was retired, does nothing: only the latest input's callbacks can act.
 */
export function SegmentSearchForm({ tagId, onSubmit, onClear }: Props) {
  const [input, setInput] = useState<Input>({ text: '', generation: 0 });
  const [invalid, setInvalid] = useState(false);
  // Updated synchronously on every input event, before React re-renders, so a retained callback sees newer typing.
  const latestInput = useRef(input);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** True only while mounted and when this render's input is still the newest one typed. */
  const isCurrentInput = () => mounted.current && latestInput.current === input;

  /** Records a new draft immediately, then renders it. */
  const changeDraft = (text: string) => {
    if (!mounted.current) return;
    const next = { text, generation: latestInput.current.generation + 1 };
    latestInput.current = next;
    setInput(next);
  };

  /** Validates this render's draft and submits it, or flags it without sending anything; stale calls do nothing. */
  const submitDraft = () => {
    if (!isCurrentInput()) return;
    const search = normalizeSegmentSearch(input.text);
    setInvalid(search === null);
    if (search !== null) onSubmit(search, tagId);
  };

  /** Clears the draft and the applied search so no earlier results remain on screen; stale calls do nothing. */
  const clearSearch = () => {
    if (!isCurrentInput()) return;
    const next = { text: '', generation: latestInput.current.generation + 1 };
    latestInput.current = next;
    setInput(next);
    setInvalid(false);
    onClear(tagId);
  };

  return (
    <View className="gap-2">
      <View className="gap-2 lg:flex-row lg:items-center">
        <TextInput
          accessibilityLabel="Search segment customers"
          placeholder="Search by name or phone"
          value={input.text}
          maxLength={CUSTOMER_SEGMENT_SEARCH_INPUT_MAX_UNITS}
          autoCorrect={false}
          returnKeyType="search"
          invalid={invalid}
          onChangeText={changeDraft}
          onSubmitEditing={submitDraft}
          className="lg:flex-1"
        />
        <Button label="Search" onPress={submitDraft} />
        <Button label="Clear search" variant="secondary" onPress={clearSearch} />
      </View>
      {invalid ? (
        <Text accessibilityRole="alert" className="text-destructive">
          {CUSTOMER_SEGMENT_MESSAGES.searchInvalid}
        </Text>
      ) : null}
    </View>
  );
}
