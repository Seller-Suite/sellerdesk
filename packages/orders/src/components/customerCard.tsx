import { Box, Text } from '@repo/ui';
import type { PublicOrder } from '@repo/contracts';

import { ORDER_DETAIL_STRINGS } from '../constants';

import { KeyValueRow } from './keyValueRow';
import { SectionCard } from './sectionCard';

/** The customer reference and the shipping address snapshot of the order; no customer name is read yet, so the recipient stands in. */
export function CustomerCard({
  order,
}: {
  order: Pick<PublicOrder, 'customerId' | 'conversationId' | 'shippingAddress'>;
}) {
  const { shippingAddress } = order;
  const addressLines = shippingAddress
    ? [
        shippingAddress.line1,
        shippingAddress.line2,
        `${shippingAddress.city}, ${shippingAddress.state} ${shippingAddress.postalCode}`,
        shippingAddress.country,
      ].filter((line): line is string => Boolean(line))
    : [];

  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.customerHeading} testID="order-customer">
      <Box className="gap-2">
        <KeyValueRow
          label={ORDER_DETAIL_STRINGS.customerRecord}
          value={`···${order.customerId.slice(-6)}`}
        />
        {shippingAddress ? (
          <>
            <KeyValueRow
              label={ORDER_DETAIL_STRINGS.recipientLabel}
              value={shippingAddress.recipientName}
            />
            <KeyValueRow label={ORDER_DETAIL_STRINGS.phoneLabel} value={shippingAddress.phone} />
          </>
        ) : null}
      </Box>
      {shippingAddress ? (
        <>
          <Text accessibilityRole="header" className="pt-2" variant="label">
            {ORDER_DETAIL_STRINGS.shippingHeading}
          </Text>
          <Box className="gap-1" testID="order-address">
            {addressLines.map((line) => (
              <Text key={line} className="text-foreground" variant="body">
                {line}
              </Text>
            ))}
          </Box>
        </>
      ) : null}
      <Text className="text-muted-foreground" variant="caption">
        {order.conversationId ? 'Linked to a conversation.' : ORDER_DETAIL_STRINGS.noConversation}
      </Text>
    </SectionCard>
  );
}
