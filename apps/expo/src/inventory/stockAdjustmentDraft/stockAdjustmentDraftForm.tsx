import { Banner, FormField, Text, TextInput } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { STOCK_ADJUSTMENT_COPY, STOCK_PREVIEW_ROWS } from './constants';
import type {
  StockAdjustmentDraftResult,
  StockAdjustmentDraftText,
  StockAdjustmentFieldName,
  StockAdjustmentScope,
  StockAdjustmentStock,
  StockSnapshot,
} from './types';
import {
  EMPTY_STOCK_ADJUSTMENT_DRAFT,
  canAdjustStock,
  createStockAdjustmentDraftKey,
  createStockAdjustmentPermissionKey,
  readStockLevel,
  unavailableStockAdjustmentDraft,
  validateStockAdjustmentDraft,
} from './utils';

export type StockAdjustmentDraftFormProps = {
  scope: StockAdjustmentScope;
  /** Stock exactly as the server reported it; the form never derives or invents it. */
  stock: StockAdjustmentStock | undefined;
  /** The member's permissions in the scoped workspace. */
  permissions: readonly string[];
  /** Receives scoped validation changes and a null-input scopeClosed result on reset/close. Nothing is sent anywhere. */
  onDraftChange?: (result: StockAdjustmentDraftResult) => void;
  /** Banner wording for the host; defaults to the draft-only notice, which is false for a host that can submit. */
  notice?: string;
};

type StockPreviewProps = {
  before: StockSnapshot;
  after: StockSnapshot | null;
};

// Shows the real stock figures before and after the change; the after column stays empty until the change is allowed.
function StockPreview({ before, after }: StockPreviewProps) {
  return (
    <View accessibilityLiveRegion="polite" className="gap-2" testID="stockAdjustmentPreview">
      <Text variant="label">{STOCK_ADJUSTMENT_COPY.PREVIEW_TITLE}</Text>
      <View className="flex-row gap-3">
        <View className="flex-1" />
        <Text className="w-20 text-right text-muted-foreground" variant="caption">
          {STOCK_ADJUSTMENT_COPY.BEFORE_LABEL}
        </Text>
        <Text className="w-20 text-right text-muted-foreground" variant="caption">
          {STOCK_ADJUSTMENT_COPY.AFTER_LABEL}
        </Text>
      </View>
      {STOCK_PREVIEW_ROWS.map(({ key, label }) => (
        <View
          accessible
          accessibilityLabel={
            after
              ? `${label}, before ${before[key]}, after ${after[key]}`
              : `${label}, before ${before[key]}, after not available`
          }
          className="flex-row gap-3"
          key={key}
        >
          <Text className="flex-1" variant="bodyCompact">
            {label}
          </Text>
          <Text className="w-20 text-right" variant="bodyCompact">
            {before[key]}
          </Text>
          <Text className="w-20 text-right" variant="bodyCompact">
            {after ? after[key] : STOCK_ADJUSTMENT_COPY.NOT_AVAILABLE}
          </Text>
        </View>
      ))}
    </View>
  );
}

// Builds the hint under the quantity field, naming how much can be removed when stock is known.
function describeQuantityHint(before: StockSnapshot | null): string {
  if (!before) {
    return STOCK_ADJUSTMENT_COPY.QUANTITY_HINT;
  }
  return `${STOCK_ADJUSTMENT_COPY.QUANTITY_HINT} Up to ${before.available} can be removed; ${before.reserved} is reserved for orders.`;
}

type DraftBodyProps = StockAdjustmentDraftFormProps;

// Holds the typed text for one scope; the parent remounts it with a new key, so a draft never crosses scopes.
function StockAdjustmentDraftBody({
  permissions,
  onDraftChange,
  scope,
  stock,
  notice,
}: DraftBodyProps) {
  const [text, setText] = useState<StockAdjustmentDraftText>(EMPTY_STOCK_ADJUSTMENT_DRAFT);
  const [touched, setTouched] = useState<Record<StockAdjustmentFieldName, boolean>>({
    quantity: false,
    reason: false,
  });
  const result = validateStockAdjustmentDraft({ scope, stock, text, permissions });
  const onDraftChangeRef = useRef(onDraftChange);
  const [closedResult] = useState(() =>
    unavailableStockAdjustmentDraft(
      scope,
      createStockAdjustmentPermissionKey(permissions),
      'scopeClosed'
    )
  );
  const registered = useRef<object | undefined>(undefined);
  const lastReported = useRef<string | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    registered.current = renderToken;
    onDraftChangeRef.current = onDraftChange;
    // Compare data, not object identity: a parent using the callback to store the draft must not loop.
    const signature = JSON.stringify(result);
    if (onDraftChange && lastReported.current !== signature) {
      lastReported.current = signature;
      onDraftChange(result);
    }
    return () => {
      registered.current = undefined;
    };
  });
  useLayoutEffect(
    () => () => {
      lastReported.current = undefined;
      onDraftChangeRef.current?.(closedResult);
    },
    [closedResult]
  );

  /** Native callbacks retained from a prior commit or opening may not edit the current draft. */
  const isCurrent = () => registered.current === renderToken && result.unavailable === null;
  // Records the edit for one field without changing the other.
  const changeField = (field: StockAdjustmentFieldName, value: string) => {
    if (isCurrent()) setText((current) => ({ ...current, [field]: value }));
  };
  // Marks a field as visited so its "required" message can show once the seller leaves it.
  const touchField = (field: StockAdjustmentFieldName) => {
    if (isCurrent()) setTouched((current) => ({ ...current, [field]: true }));
  };
  // Shows a field's message only after the seller has typed in it or left it.
  const visibleError = (field: StockAdjustmentFieldName) =>
    text[field] !== '' || touched[field] ? result.errors[field] : undefined;

  if (result.unavailable === 'noPermission') {
    return <Banner tone="info">{STOCK_ADJUSTMENT_COPY.NO_PERMISSION}</Banner>;
  }

  const isStockUnavailable = result.unavailable === 'stockUnavailable';
  return (
    <View className="gap-4" testID="stockAdjustmentDraftForm">
      {result.before && stock?.variantLabel ? (
        <Text variant="label">{stock.variantLabel}</Text>
      ) : null}
      <Banner tone="info">{notice ?? STOCK_ADJUSTMENT_COPY.DRAFT_NOTICE}</Banner>
      {isStockUnavailable ? (
        <Banner tone="error">{STOCK_ADJUSTMENT_COPY.STOCK_UNAVAILABLE}</Banner>
      ) : null}
      <FormField
        error={visibleError('quantity')}
        hint={describeQuantityHint(result.before)}
        label={STOCK_ADJUSTMENT_COPY.QUANTITY_LABEL}
        required
      >
        <TextInput
          autoComplete="off"
          autoCorrect={false}
          editable={!isStockUnavailable}
          keyboardType="numbers-and-punctuation"
          onBlur={() => touchField('quantity')}
          onChangeText={(value) => changeField('quantity', value)}
          placeholder={STOCK_ADJUSTMENT_COPY.QUANTITY_PLACEHOLDER}
          testID="stockAdjustmentQuantityInput"
          value={text.quantity}
        />
      </FormField>
      {result.before ? (
        <StockPreview after={result.preview?.after ?? null} before={result.before} />
      ) : null}
      <FormField
        error={visibleError('reason')}
        hint={STOCK_ADJUSTMENT_COPY.REASON_HINT}
        label={STOCK_ADJUSTMENT_COPY.REASON_LABEL}
        required
      >
        <TextInput
          autoComplete="off"
          editable={!isStockUnavailable}
          onBlur={() => touchField('reason')}
          onChangeText={(value) => changeField('reason', value)}
          placeholder={STOCK_ADJUSTMENT_COPY.REASON_PLACEHOLDER}
          returnKeyType="done"
          testID="stockAdjustmentReasonInput"
          value={text.reason}
        />
      </FormField>
    </View>
  );
}

/**
 * Tracks the newest accepted server version within one authenticated opening. Stock mutations increment the
 * variant version; a lower version or conflicting figures at the same version are stale/inconsistent.
 */
function ScopedDraft(props: StockAdjustmentDraftFormProps) {
  const permissionKey = createStockAdjustmentPermissionKey(props.permissions);
  const level = canAdjustStock(props.permissions)
    ? readStockLevel(props.stock, props.scope, permissionKey)
    : null;
  const current = level && props.stock ? { ...level, version: props.stock.version } : null;
  const [latest, setLatest] = useState(current);
  if (current && (!latest || current.version > latest.version)) setLatest(current);
  const stale = Boolean(
    current &&
    latest &&
    (current.version < latest.version ||
      (current.version === latest.version &&
        (current.onHand !== latest.onHand || current.reserved !== latest.reserved)))
  );
  const stock = current && !stale ? props.stock : undefined;
  // Losing stock invalidates the old draft; an eventual fresh read starts with empty values.
  return (
    <StockAdjustmentDraftBody {...props} stock={stock} key={stock ? 'available' : 'unavailable'} />
  );
}

/**
 * Draft-only signed quantity and required reason. Neither a submit action nor a network client is present.
 * Every opening, authentication/permission scope or unavailable snapshot clears the prior draft.
 */
export function StockAdjustmentDraftForm(props: StockAdjustmentDraftFormProps) {
  return (
    <ScopedDraft {...props} key={createStockAdjustmentDraftKey(props.scope, props.permissions)} />
  );
}
