import { Text } from '@repo/ui';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { View } from 'react-native';

import { resolveVariants } from './combinations';
import { OptionsEditor } from './optionsEditor';
import type { ProductDraft, ProductDraftAction } from './types';
import { countHiddenRowEntries } from './utils';
import { evaluateProductDraft } from './validation';
import { VariantGrid } from './variantGrid';

export type ProductOptionsVariantsEditorProps = {
  draft: ProductDraft;
  dispatch: (action: ProductDraftAction) => void;
  /** Reveals required-field messages too, for example after a save attempt. Format problems always show. */
  showErrors?: boolean;
  disabled?: boolean;
  currency?: string;
};

/**
 * Edits a product's optional options and its variant rows. It is a controlled view of the draft: the parent
 * owns the state, applies `productDraftReducer`, and later builds the request with `evaluateProductDraft`.
 * This pure editor has no account identity; a future route must key/remount the draft on user, workspace and
 * write-permission scope changes and discard callbacks from the old scope.
 */
export function ProductOptionsVariantsEditor({
  draft,
  dispatch,
  showErrors = false,
  disabled = false,
  currency = 'INR',
}: ProductOptionsVariantsEditorProps) {
  // Native controls can deliver a delayed callback after disabling or unmounting. Keep the dispatch
  // boundary tied to the currently committed instance, not the render which created a callback.
  const activeDispatch = useRef<ProductOptionsVariantsEditorProps['dispatch'] | null>(null);
  useLayoutEffect(() => {
    activeDispatch.current = disabled ? null : dispatch;
    return () => {
      activeDispatch.current = null;
    };
  }, [disabled, dispatch]);
  const dispatchEnabled = useCallback(
    (action: ProductDraftAction) => activeDispatch.current?.(action),
    []
  );
  const resolved = useMemo(() => resolveVariants(draft), [draft]);
  const { issues } = useMemo(() => evaluateProductDraft(draft), [draft]);
  const hiddenEntryCount = countHiddenRowEntries(
    draft,
    resolved.rows.map((row) => row.key)
  );

  return (
    <View className="gap-5">
      <OptionsEditor
        disabled={disabled}
        dispatch={dispatchEnabled}
        draft={draft}
        issues={issues}
        showErrors={showErrors}
      />
      {hiddenEntryCount > 0 ? (
        <Text className="text-muted-foreground" variant="bodyCompact">
          {`Details entered for hidden variants: ${hiddenEntryCount}. Undo the option change to bring them back.`}
        </Text>
      ) : null}
      <VariantGrid
        currency={currency}
        disabled={disabled}
        dispatch={dispatchEnabled}
        draft={draft}
        issues={issues}
        overLimit={resolved.overLimit}
        rows={resolved.rows}
        showErrors={showErrors}
      />
      <Text className="text-muted-foreground" variant="bodyCompact">
        New variants start with zero stock. The server calculates the final prices.
      </Text>
    </View>
  );
}
