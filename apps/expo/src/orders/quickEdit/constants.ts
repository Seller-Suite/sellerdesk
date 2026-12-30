import type { Permission } from '@repo/contracts';

import type { QuickEditActionId } from './types';

/** The steps the quick edit offers, in menu order; none of them sends an order version. */
export const QUICK_EDIT_ACTION_IDS: readonly QuickEditActionId[] = ['confirm', 'process', 'cancel'];

/** Row labels, the same words as the order detail steps. */
export const QUICK_EDIT_ACTION_LABELS: Record<QuickEditActionId, string> = {
  confirm: 'Confirm order',
  process: 'Start processing',
  cancel: 'Cancel order',
};

/** The permission every quick edit step needs, as the order detail rules require it. The server re-checks it. */
export const QUICK_EDIT_REQUIRED_PERMISSION: Permission = 'orders.create';

/** The permission to see orders at all; without it the quick edit stays closed, even to open-detail. */
export const QUICK_EDIT_READ_PERMISSION: Permission = 'orders.read';

/** Copy of the menu rows and sheet that are not steps. */
export const QUICK_EDIT_STRINGS = {
  openDetail: 'Open order details',
  close: 'Close',
} as const;

/** Chip look of the status trigger, matching the order list filter chips. */
export const QUICK_EDIT_TRIGGER_CLASSES =
  'min-h-10 flex-row items-center justify-center rounded-full border border-border bg-card px-3 active:opacity-80';

/** The wrapper gives the anchored web menu a readable width and its positioning context. */
export const QUICK_EDIT_ANCHOR_CLASSES = 'relative min-w-56 items-start';
