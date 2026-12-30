import { Box, Text } from '@repo/ui';
import {
  fulfilmentMethodNeedsAddress,
  fulfilmentMethodSchema,
  type FulfilmentMethod,
  type PublicOrder,
} from '@repo/contracts';

import {
  FULFILMENT_METHOD_LABELS,
  FULFILMENT_STATUS_LABELS,
  IN_PERSON_FULFILMENT_STATUS_LABELS,
  ORDER_DETAIL_STRINGS,
  ORDER_STATUS_LABELS,
  RETURN_STATUS_LABELS,
  UNRECORDED_STATE_LABEL,
} from '../constants';
import { formatOrderDate } from '../utils';

import { KeyValueRow } from './keyValueRow';
import { SectionCard } from './sectionCard';

/** Reads a label from a map, or null when the value is not a key it holds (unknown, legacy or not a string). */
function readOptionalLabel(labels: Partial<Record<string, string>>, value: unknown): string | null {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(labels, value)) {
    return null;
  }
  return labels[value] ?? null;
}

/** Reads a label for a stored value, or the unrecorded label when the value is not a key this app knows. */
function readStateLabel(labels: Partial<Record<string, string>>, value: unknown): string {
  return readOptionalLabel(labels, value) ?? UNRECORDED_STATE_LABEL;
}

/** Parses a stored fulfilment method with the contract schema; an unknown or missing one yields null, never a guess. */
function parseFulfilmentMethod(value: unknown): FulfilmentMethod | null {
  const parsed = fulfilmentMethodSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Picks the fulfilment label: in-person orders say handover, and only a delivered one says it happened. */
function readFulfilmentLabel(method: FulfilmentMethod | null, status: unknown): string {
  const inPerson = method !== null && !fulfilmentMethodNeedsAddress(method);
  const inPersonLabel = inPerson
    ? readOptionalLabel(IN_PERSON_FULFILMENT_STATUS_LABELS, status)
    : null;
  return inPersonLabel ?? readStateLabel(FULFILMENT_STATUS_LABELS, status);
}

/**
 * Chooses the tracking line. Shipped methods say tracking is not available yet; in-person methods never
 * mention tracking as pending and claim a handover only once the server records the order delivered. An
 * unknown method gets no line, because neither a parcel nor a handover can be assumed.
 */
function readHandoverNote(method: FulfilmentMethod | null, status: unknown): string | null {
  if (method === null) {
    return null;
  }
  if (fulfilmentMethodNeedsAddress(method)) {
    return ORDER_DETAIL_STRINGS.trackingNote;
  }
  return status === 'delivered'
    ? ORDER_DETAIL_STRINGS.handedOverInPersonNote
    : ORDER_DETAIL_STRINGS.pendingHandoverNote;
}

/**
 * The current state, how the order reaches the customer and the two timestamps the order carries. It is a
 * summary, not an audit log: the API has no order history yet, so no past event is invented here. A pickup
 * or counter order is handed over in person: it never shows tracking, and it reads as handed over only when
 * the recorded fulfilment status is delivered. Values this app does not know show as not recorded.
 */
export function OrderStateSummary({
  order,
}: {
  order: Pick<
    PublicOrder,
    'status' | 'fulfilmentStatus' | 'fulfilmentMethod' | 'returnStatus' | 'createdAt' | 'updatedAt'
  >;
}) {
  const method = parseFulfilmentMethod(order.fulfilmentMethod);
  const handoverNote = readHandoverNote(method, order.fulfilmentStatus);

  return (
    <SectionCard heading={ORDER_DETAIL_STRINGS.statusSummaryHeading} testID="order-state-summary">
      <Text className="text-muted-foreground" variant="caption">
        {ORDER_DETAIL_STRINGS.statusSummaryNote}
      </Text>
      <Box className="gap-2">
        <KeyValueRow label="Placed" value={formatOrderDate(order.createdAt)} />
        <KeyValueRow label="Last changed" value={formatOrderDate(order.updatedAt)} />
        <KeyValueRow label="Order" value={readStateLabel(ORDER_STATUS_LABELS, order.status)} />
        <KeyValueRow
          label="Delivery method"
          testID="fulfilment-method"
          value={readStateLabel(FULFILMENT_METHOD_LABELS, method)}
        />
        <KeyValueRow
          label="Fulfilment"
          testID="fulfilment-status"
          value={readFulfilmentLabel(method, order.fulfilmentStatus)}
        />
        <KeyValueRow
          label="Return"
          value={readStateLabel(RETURN_STATUS_LABELS, order.returnStatus)}
        />
      </Box>
      {handoverNote === null ? null : (
        <Text className="text-muted-foreground" variant="caption">
          {handoverNote}
        </Text>
      )}
    </SectionCard>
  );
}
