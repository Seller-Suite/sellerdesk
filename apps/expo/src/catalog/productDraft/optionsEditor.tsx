import { Button, FormField, Text, TextInput } from '@repo/ui';
import { View } from 'react-native';

import { canAddOption, canAddValue } from './draftModel';
import { FieldError } from './fieldError';
import type { DraftIssue, ProductDraft, ProductDraftAction, ProductOptionDraft } from './types';
import { findVisibleIssueMessage, ISSUE_TARGETS, isBlank } from './utils';

type OptionsEditorProps = {
  draft: ProductDraft;
  dispatch: (action: ProductDraftAction) => void;
  issues: DraftIssue[];
  showErrors: boolean;
  disabled: boolean;
};

/** Names an option for assistive technology even before the seller has typed its name. */
function describeOption(option: ProductOptionDraft, position: number): string {
  return isBlank(option.name) ? `Option ${position + 1}` : option.name.trim();
}

/** Names a removed option for its restore button from what was typed into it. */
function describeRemovedOption(option: ProductOptionDraft): string {
  if (!isBlank(option.name)) return option.name.trim();
  const firstValue = option.values.find((value) => !isBlank(value.text));
  return firstValue ? `option with ${firstValue.text.trim()}` : 'option';
}

/** Edits one option's name and values; removing it only sets it aside so it can be restored. */
function OptionCard({
  option,
  position,
  draft,
  dispatch,
  issues,
  showErrors,
  disabled,
}: OptionsEditorProps & { option: ProductOptionDraft; position: number }) {
  const optionLabel = describeOption(option, position);
  return (
    <View className="gap-3 rounded-lg border border-border bg-card p-3">
      <FormField
        error={findVisibleIssueMessage(issues, ISSUE_TARGETS.optionName(option.id), showErrors)}
        hint="For example Size or Color."
        label="Option name"
      >
        <TextInput
          accessibilityLabel={`Option ${position + 1} name`}
          editable={!disabled}
          invalid={
            findVisibleIssueMessage(issues, ISSUE_TARGETS.optionName(option.id), showErrors) !==
            undefined
          }
          onChangeText={(name) => dispatch({ type: 'renameOption', optionId: option.id, name })}
          value={option.name}
        />
      </FormField>

      <View className="gap-2">
        <Text variant="label">Values</Text>
        {option.values.map((value, valuePosition) => {
          const message = findVisibleIssueMessage(
            issues,
            ISSUE_TARGETS.value(value.id),
            showErrors
          );
          return (
            <View className="gap-1" key={value.id}>
              <View className="flex-row items-center gap-2">
                <View className="min-w-0 flex-1">
                  <TextInput
                    accessibilityLabel={`${optionLabel} value ${valuePosition + 1}`}
                    editable={!disabled}
                    invalid={message !== undefined}
                    onChangeText={(text) =>
                      dispatch({
                        type: 'setValueText',
                        optionId: option.id,
                        valueId: value.id,
                        text,
                      })
                    }
                    placeholder="Value"
                    value={value.text}
                  />
                </View>
                <Button
                  accessibilityLabel={`Remove value ${
                    isBlank(value.text) ? valuePosition + 1 : value.text.trim()
                  } from ${optionLabel}`}
                  disabled={disabled}
                  label="Remove"
                  onPress={() =>
                    dispatch({ type: 'removeValue', optionId: option.id, valueId: value.id })
                  }
                  size="sm"
                  variant="ghost"
                />
              </View>
              <FieldError message={message} />
            </View>
          );
        })}
        <FieldError
          message={findVisibleIssueMessage(
            issues,
            ISSUE_TARGETS.optionValues(option.id),
            showErrors
          )}
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            accessibilityLabel={`Add value to ${optionLabel}`}
            disabled={disabled || !canAddValue(draft, option.id)}
            label="Add value"
            onPress={() => dispatch({ type: 'addValue', optionId: option.id })}
            size="sm"
            variant="secondary"
          />
          <Button
            accessibilityLabel={`Remove ${optionLabel}`}
            disabled={disabled}
            label="Remove option"
            onPress={() => dispatch({ type: 'removeOption', optionId: option.id })}
            size="sm"
            variant="ghost"
          />
        </View>
      </View>
    </View>
  );
}

/** Lists removed options and values that can still be restored, so no entry is lost to a stray tap. */
function RemovedEntries({ draft, dispatch, disabled }: OptionsEditorProps) {
  const restorableValues = draft.removedValues.filter((removed) =>
    draft.options.some((option) => option.id === removed.optionId)
  );
  if (draft.removedOptions.length === 0 && restorableValues.length === 0) return null;
  return (
    <View className="gap-2">
      <Text variant="label">Removed</Text>
      <View className="flex-row flex-wrap gap-2">
        {draft.removedOptions.map((option) => (
          <Button
            disabled={disabled || !canAddOption(draft)}
            key={option.id}
            label={`Restore ${describeRemovedOption(option)}`}
            onPress={() => dispatch({ type: 'restoreOption', optionId: option.id })}
            size="sm"
            variant="ghost"
          />
        ))}
        {restorableValues.map((removed) => {
          const option = draft.options.find((candidate) => candidate.id === removed.optionId);
          const optionName = option && !isBlank(option.name) ? option.name.trim() : 'option';
          return (
            <Button
              disabled={disabled || !canAddValue(draft, removed.optionId)}
              key={removed.value.id}
              label={`Restore ${removed.value.text.trim() || 'cleared value'} (${optionName})`}
              onPress={() =>
                dispatch({
                  type: 'restoreValue',
                  optionId: removed.optionId,
                  valueId: removed.value.id,
                })
              }
              size="sm"
              variant="ghost"
            />
          );
        })}
      </View>
    </View>
  );
}

/** The options section: optional option names with their values, plus removed entries that can come back. */
export function OptionsEditor(props: OptionsEditorProps) {
  const { draft, dispatch, issues, showErrors, disabled } = props;
  const addDisabled = disabled || !canAddOption(draft);
  return (
    <View className="gap-3">
      <Text variant="title">Options</Text>
      <Text className="text-muted-foreground" variant="bodyCompact">
        Leave this empty for a single product. Add options like Size or Color to sell versions of
        it, with a row for each combination.
      </Text>
      {draft.options.map((option, position) => (
        <OptionCard {...props} key={option.id} option={option} position={position} />
      ))}
      <FieldError message={findVisibleIssueMessage(issues, ISSUE_TARGETS.options, showErrors)} />
      <RemovedEntries {...props} />
      <View className="flex-row">
        <Button
          disabled={addDisabled}
          label="Add option"
          onPress={() => dispatch({ type: 'addOption' })}
          size="sm"
          variant="secondary"
        />
      </View>
    </View>
  );
}
