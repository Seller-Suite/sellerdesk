import { ORDER_LINE_QUANTITY_MAX, ORDER_LINES_MAX } from '@repo/contracts';

export const DRAFT_QUANTITY_TEXT_MAX = String(ORDER_LINE_QUANTITY_MAX).length;

export const ORDER_LINES_COPY = {
  title: 'Order items',
  empty: 'Select a product variant to add an item.',
  invalidSelection: 'This catalog variant could not be verified.',
  staleSelection: 'An older catalog snapshot was ignored. Refresh the product before adding more.',
  quantityInvalid: `Enter a whole quantity from 1 to ${ORDER_LINE_QUANTITY_MAX}.`,
  lineLimit: `An order can contain up to ${ORDER_LINES_MAX} distinct variants.`,
  quantityLimit: `A line can contain up to ${ORDER_LINE_QUANTITY_MAX} units.`,
  stockLimit:
    'The last known available stock is lower than the requested quantity. Refresh the product or reduce the quantity.',
  stockNote: 'Stock has not been reserved. Availability is checked again by the server.',
  priceNote: 'Catalog unit price (not final)',
  defaultVariant: 'Default variant',
  remove: 'Remove',
  quantity: 'Quantity',
  denied: 'You do not have access to edit draft order items in this workspace.',
} as const;
