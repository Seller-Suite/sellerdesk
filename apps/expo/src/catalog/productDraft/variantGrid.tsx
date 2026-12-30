import { Banner, FormField, Pressable, Text, TextInput } from '@repo/ui';
import { View } from 'react-native';

import { formatCatalogPrice } from '../utils';

import { DISCOUNT_KIND_CHOICES, DRAFT_MESSAGES } from './constants';
import { FieldError } from './fieldError';
import type { DraftIssue, ProductDraft, ProductDraftAction, VariantRow } from './types';
import {
  findVisibleIssueMessage,
  getRowFields,
  ISSUE_TARGETS,
  previewSalePriceMinor,
} from './utils';

type VariantGridProps = {
  draft: ProductDraft;
  rows: VariantRow[];
  overLimit: boolean;
  dispatch: (action: ProductDraftAction) => void;
  issues: DraftIssue[];
  showErrors: boolean;
  disabled: boolean;
  currency: string;
};

/** One variant's fields: SKU, regular price and an optional flat or percentage discount. */
function VariantRowCard({
  row,
  draft,
  dispatch,
  issues,
  showErrors,
  disabled,
  currency,
}: Omit<VariantGridProps, 'rows' | 'overLimit'> & { row: VariantRow }) {
  const fields = getRowFields(draft, row.key);
  const skuMessage = findVisibleIssueMessage(
    issues,
    ISSUE_TARGETS.rowField(row.key, 'sku'),
    showErrors
  );
  const priceMessage = findVisibleIssueMessage(
    issues,
    ISSUE_TARGETS.rowField(row.key, 'regularPrice'),
    showErrors
  );
  const discountMessage = findVisibleIssueMessage(
    issues,
    ISSUE_TARGETS.rowField(row.key, 'discount'),
    showErrors
  );
  const labelMessage = findVisibleIssueMessage(
    issues,
    ISSUE_TARGETS.rowField(row.key, 'label'),
    showErrors
  );
  const estimatedMinor = previewSalePriceMinor(fields);
  const discountUnit = fields.discountKind === 'percent' ? 'percent' : currency;

  return (
    <View className="gap-3 rounded-lg border border-border bg-card p-3">
      <Text variant="title">{row.displayLabel}</Text>
      <View className="gap-3 lg:flex-row">
        <View className="lg:flex-1">
          <FormField error={skuMessage} label="SKU (optional)">
            <TextInput
              accessibilityLabel={`SKU for ${row.accessibleLabel}`}
              autoCapitalize="characters"
              editable={!disabled}
              invalid={skuMessage !== undefined}
              onChangeText={(sku) =>
                dispatch({ type: 'setRowFields', rowKey: row.key, patch: { sku } })
              }
              value={fields.sku}
            />
          </FormField>
        </View>
        <View className="lg:flex-1">
          <FormField error={priceMessage} label={`Price (${currency})`} required>
            <TextInput
              accessibilityLabel={`Price for ${row.accessibleLabel}`}
              editable={!disabled}
              inputMode="decimal"
              invalid={priceMessage !== undefined}
              onChangeText={(regularPrice) =>
                dispatch({ type: 'setRowFields', rowKey: row.key, patch: { regularPrice } })
              }
              placeholder="0.00"
              value={fields.regularPrice}
            />
          </FormField>
        </View>
        <View className="gap-2 lg:flex-1">
          <Text variant="labelLarge" className="lg:text-label">
            Discount
          </Text>
          <View
            accessibilityLabel={`Discount type for ${row.accessibleLabel}`}
            accessibilityRole="radiogroup"
            className="flex-row gap-2"
          >
            {DISCOUNT_KIND_CHOICES.map((choice) => {
              const selected = fields.discountKind === choice.kind;
              return (
                <Pressable
                  accessibilityLabel={`${choice.label} discount for ${row.accessibleLabel}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected, disabled }}
                  className={
                    selected
                      ? 'min-h-11 flex-1 items-center justify-center rounded-sm border border-primary bg-accent px-2'
                      : 'min-h-11 flex-1 items-center justify-center rounded-sm border border-border bg-card px-2'
                  }
                  disabled={disabled}
                  key={choice.kind}
                  onPress={() =>
                    dispatch({
                      type: 'setRowFields',
                      rowKey: row.key,
                      patch: { discountKind: choice.kind },
                    })
                  }
                >
                  <Text variant="label">{choice.label}</Text>
                </Pressable>
              );
            })}
          </View>
          {fields.discountKind === 'none' ? null : (
            <TextInput
              accessibilityLabel={`Discount ${discountUnit} for ${row.accessibleLabel}`}
              editable={!disabled}
              inputMode="decimal"
              invalid={discountMessage !== undefined}
              onChangeText={(discountValue) =>
                dispatch({
                  type: 'setRowFields',
                  rowKey: row.key,
                  patch: { discountValue },
                  expectedDiscountKind: fields.discountKind,
                })
              }
              placeholder={
                fields.discountKind === 'percent' ? 'Percent, e.g. 10' : 'Amount, e.g. 50'
              }
              value={fields.discountValue}
            />
          )}
          <FieldError message={discountMessage} />
        </View>
      </View>
      <FieldError message={labelMessage} />
      {estimatedMinor === undefined ? null : (
        <Text className="text-muted-foreground" variant="bodyCompact">
          {`Estimated price after discount: ${formatCatalogPrice(currency, estimatedMinor)}. The server sets the final price.`}
        </Text>
      )}
    </View>
  );
}

/** The variant grid: a single default row for a simple product, otherwise one row per option combination. */
export function VariantGrid(props: VariantGridProps) {
  const { rows, overLimit, issues, showErrors } = props;
  return (
    <View className="gap-3">
      <Text variant="title">{rows.length > 1 ? `Variants (${rows.length})` : 'Pricing'}</Text>
      {!overLimit && (
        <FieldError message={findVisibleIssueMessage(issues, ISSUE_TARGETS.variants, showErrors)} />
      )}
      {overLimit ? (
        <Banner icon="alertCircle" tone="error">
          {DRAFT_MESSAGES.VARIANTS_TOO_MANY}
        </Banner>
      ) : (
        rows.map((row) => <VariantRowCard {...props} key={row.key} row={row} />)
      )}
    </View>
  );
}
