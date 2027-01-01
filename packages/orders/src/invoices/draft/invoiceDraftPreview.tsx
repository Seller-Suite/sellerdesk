import { Box, Card, Text } from '@repo/ui';
import { useSyncExternalStore } from 'react';

import { KeyValueRow } from '../../components/keyValueRow';
import { formatMinorAmount } from '../../utils';
import {
  readInvoiceDraftPreview,
  type InvoiceDraftOpening,
  type InvoiceDraftReadSnapshot,
  type InvoiceDraftReadSource,
} from './model';

const unavailable: InvoiceDraftReadSnapshot = { state: 'unavailable' };
const serverSnapshot = () => unavailable;
const serverEpoch = () => 0;

/**
 * Unmounted, read-only draft preview. It does not acquire or retain private data, offer a
 * Generate/Save/Share action, or claim that the order is an issued invoice.
 */
export function InvoiceDraftPreviewPanel({
  opening,
  source,
}: {
  opening: InvoiceDraftOpening;
  source: InvoiceDraftReadSource;
}) {
  const snapshot = useSyncExternalStore(source.subscribe, source.getSnapshot, serverSnapshot);
  const epoch = useSyncExternalStore(source.subscribe, source.getEpoch, serverEpoch);
  const preview = readInvoiceDraftPreview(snapshot, opening, epoch);
  if (!preview) {
    return (
      <Card className="gap-2 p-4" testID="invoice-draft-unavailable">
        <Text accessibilityRole="header" variant="title">
          Invoice draft unavailable
        </Text>
        <Text variant="body">A current authorized order is required to preview a draft.</Text>
      </Card>
    );
  }

  const { totals, items, currency } = preview;
  const money = (value: number) => formatMinorAmount(value);
  return (
    <Card className="gap-5 p-4 lg:p-6" testID="invoice-draft-preview">
      <Box className="gap-2">
        <Text accessibilityRole="header" variant="title">
          Invoice draft preview
        </Text>
        <Text variant="body">Not issued. For internal review only; this is not a tax invoice.</Text>
        <Text testID="invoice-draft-not-sent" variant="body">
          Not sent. Nothing from this preview has been shared with the customer.
        </Text>
        <KeyValueRow label="Order number" value={preview.orderNumber} />
        <KeyValueRow label="Order version" value={String(preview.orderVersion)} />
        <KeyValueRow label="Currency" value={currency} />
      </Box>
      <Box className="gap-2">
        <Text accessibilityRole="header" variant="title">
          Order items
        </Text>
        {items.map((line) => (
          <Box
            className="gap-2 rounded-lg border border-border p-3"
            key={line.lineId}
            testID={`invoice-draft-line-${line.lineId}`}
          >
            <Text variant="body">{line.productName}</Text>
            {line.variantLabel ? <Text variant="body">{line.variantLabel}</Text> : null}
            <KeyValueRow label="Quantity" value={String(line.quantity)} />
            <KeyValueRow label="Unit price" value={money(line.unitPriceMinor)} />
            <KeyValueRow label="Order-line discount" value={money(line.discountMinor)} />
            <KeyValueRow label="Recorded order-line tax" value={money(line.taxMinor)} />
            <KeyValueRow label="Line total" value={money(line.totalMinor)} />
          </Box>
        ))}
      </Box>
      <Box className="gap-2">
        <Text accessibilityRole="header" variant="title">
          Recorded order amounts
        </Text>
        <KeyValueRow label="Subtotal" value={money(totals.subtotalMinor)} />
        <KeyValueRow label="Discount" value={money(totals.discountMinor)} />
        <KeyValueRow label="Recorded order tax" value={money(totals.taxMinor)} />
        <KeyValueRow label="Shipping" value={money(totals.shippingMinor)} />
        <KeyValueRow label="Order total" value={money(totals.totalMinor)} emphasis />
        <KeyValueRow
          label="Remaining on this order"
          value={money(preview.remainingMinor)}
          testID="invoice-draft-order-remaining"
        />
        <Text className="text-muted-foreground" variant="body">
          Remaining is from the order payment ledger, not an invoice balance or payment request.
        </Text>
      </Box>
    </Card>
  );
}
