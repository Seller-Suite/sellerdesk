import { Box, Button, Card, FormField, Text, TextInput } from '@repo/ui';

import { formatMinorAmount } from '../../utils';
import { DRAFT_QUANTITY_TEXT_MAX, ORDER_LINES_COPY as copy } from './constants';
import { parseDraftLineQuantity } from './state';
import type { DraftOrderLine, DraftOrderLinesController } from './types';

/** A focused line editor with a catalog-price hint and an honest, last-known stock warning, not payable totals. */
function DraftLineRow({
  line,
  changeQuantity,
  remove,
}: {
  line: DraftOrderLine;
  changeQuantity: DraftOrderLinesController['changeQuantity'];
  remove: DraftOrderLinesController['remove'];
}) {
  const { variant, variantId, quantityText } = line;
  const quantity = parseDraftLineQuantity(quantityText);
  const shortage = quantity !== null && quantity > variant.available;
  const label = `${variant.productName}, ${variant.label || copy.defaultVariant}`;
  const quantityError = quantity === null ? copy.quantityInvalid : undefined;
  return (
    <Box className="gap-2 border-t border-border pt-3" testID={`draft-order-line-${variantId}`}>
      <Text variant="label">{variant.productName}</Text>
      <Text variant="body" className="text-muted-foreground">
        {variant.label || copy.defaultVariant}
      </Text>
      {variant.sku ? (
        <Text variant="caption" className="text-muted-foreground">
          SKU {variant.sku}
        </Text>
      ) : null}
      {variant.currency === 'INR' ? (
        <Text variant="caption" className="text-muted-foreground">
          {copy.priceNote}: {formatMinorAmount(variant.salePriceMinor)}
        </Text>
      ) : null}
      <Text variant="body" className="text-muted-foreground">
        Last known available: {variant.available}
      </Text>
      {shortage ? (
        <Text
          variant="body"
          accessibilityLiveRegion="polite"
          className="text-destructive"
          testID={`draft-order-stock-warning-${variantId}`}
        >
          {copy.stockLimit}
        </Text>
      ) : null}
      <FormField label={copy.quantity} error={quantityError}>
        <TextInput
          accessibilityLabel={`Quantity for ${label}`}
          keyboardType="number-pad"
          maxLength={DRAFT_QUANTITY_TEXT_MAX}
          value={quantityText}
          invalid={Boolean(quantityError)}
          onChangeText={(text) => changeQuantity(variantId, text)}
          testID={`draft-order-quantity-${variantId}`}
        />
      </FormField>
      <Box className="flex-row flex-wrap">
        <Button
          label={copy.remove}
          accessibilityLabel={`Remove ${label}`}
          variant="secondary"
          size="sm"
          onPress={() => remove(variantId)}
          testID={`draft-order-remove-${variantId}`}
        />
      </Box>
    </Box>
  );
}

/** Controlled editor for the draft session. The parent owns the picker and submission form. */
export function ManualOrderLinesEditor({
  state,
  changeQuantity,
  remove,
}: Pick<DraftOrderLinesController, 'state' | 'changeQuantity' | 'remove'>) {
  return (
    <Card className="gap-3 p-4" testID="manual-order-lines-editor">
      <Text accessibilityRole="header" variant="title">
        {copy.title}
      </Text>
      {state.notice ? (
        <Text
          variant="body"
          accessibilityLiveRegion="polite"
          className="text-destructive"
          testID="draft-order-line-notice"
        >
          {state.notice}
        </Text>
      ) : null}
      {state.lines.length === 0 ? (
        <Text variant="body" className="text-muted-foreground">
          {copy.empty}
        </Text>
      ) : (
        state.lines.map((line) => (
          <DraftLineRow
            key={line.variantId}
            line={line}
            changeQuantity={changeQuantity}
            remove={remove}
          />
        ))
      )}
      <Text variant="caption" className="text-muted-foreground">
        {copy.stockNote}
      </Text>
    </Card>
  );
}
