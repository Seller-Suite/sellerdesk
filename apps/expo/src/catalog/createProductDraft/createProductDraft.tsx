import type { OrderCurrency } from '@repo/contracts';
import { Button, FormField, Text, TextInput } from '@repo/ui';
import { useMemo, useReducer, useState, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';

import { createEmptyProductDraft, productDraftReducer } from '../productDraft/draftModel';
import { ProductOptionsVariantsEditor } from '../productDraft/productOptionsVariantsEditor';
import type { ProductDraft, ProductDraftAction, DraftIssue } from '../productDraft/types';
import { findVisibleIssueMessage, ISSUE_TARGETS } from '../productDraft/utils';
import { evaluateProductDraft } from '../productDraft/validation';

/** The host supplies a fresh scope for each authorized session, workspace and permission set. */
export function CreateProductDraft({ scopeKey }: { scopeKey: string }) {
  return <DraftForm key={scopeKey} />;
}

/** Keep all edits local and check the current request shape without saving or submitting it. */
function DraftForm() {
  const [draft, dispatch] = useReducer(productDraftReducer, undefined, createEmptyProductDraft);
  const [checked, setChecked] = useState(false);
  const { issues, body } = useMemo(() => evaluateProductDraft(draft), [draft]);

  return (
    <ProductDraftForm draft={draft} dispatch={dispatch} checked={checked} issues={issues}>
      <Button label="Check draft" onPress={() => setChecked(true)} />
      <Text accessibilityLiveRegion="polite" className="text-muted-foreground">
        {!checked
          ? 'This draft is only kept while the form is open.'
          : body
            ? 'Draft is valid. Nothing has been saved.'
            : 'Review the highlighted fields above.'}
      </Text>
    </ProductDraftForm>
  );
}

/** Render the same editable fields for local checks and for an explicitly authorized submission. */
export function ProductDraftForm({
  draft,
  dispatch,
  checked,
  issues,
  currency,
  disabled = false,
  children,
}: {
  draft: ProductDraft;
  dispatch: (action: ProductDraftAction) => void;
  checked: boolean;
  issues: DraftIssue[];
  currency?: OrderCurrency;
  disabled?: boolean;
  children: ReactNode;
}) {
  // Connect each product input to the same issue targets used by the shared draft evaluator.
  function productField(field: 'name' | 'category' | 'description', label: string) {
    const multiline = field === 'description';
    return (
      <FormField
        label={label}
        required={field === 'name'}
        error={findVisibleIssueMessage(issues, ISSUE_TARGETS.productField(field), checked)}
      >
        <TextInput
          accessibilityLabel={label}
          editable={!disabled}
          value={draft[field]}
          multiline={multiline}
          className={multiline ? 'min-h-28 align-top' : undefined}
          onChangeText={(value) => dispatch({ type: 'setProductField', field, value })}
        />
      </FormField>
    );
  }

  return (
    <ScrollView
      className="flex-1 bg-background"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="p-4 lg:p-6"
    >
      <View className="w-full max-w-3xl self-center gap-5">
        <Text accessibilityRole="header" variant="title">
          Add product
        </Text>
        <View className="gap-4 rounded-lg border border-border bg-card p-4">
          {productField('name', 'Product name')}
          {productField('category', 'Category')}
          {productField('description', 'Description')}
        </View>
        <ProductOptionsVariantsEditor
          currency={currency}
          disabled={disabled}
          draft={draft}
          dispatch={dispatch}
          showErrors={checked}
        />
        {children}
      </View>
    </ScrollView>
  );
}
