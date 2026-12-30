import type { OrderListItem, Permission } from '@repo/contracts';

/** The order steps the status quick edit can offer: the three that need no order version. */
export type QuickEditActionId = 'confirm' | 'process' | 'cancel';

/** The active session user, workspace and what that member may do there. */
export type QuickEditScope = {
  userId: string;
  workspaceId: string;
  permissions: readonly Permission[];
};

/** The fields of an order list row the quick edit reads; the list never carries a version. */
export type QuickEditOrderRow = Pick<
  OrderListItem,
  'id' | 'orderNumber' | 'status' | 'fulfilmentStatus' | 'returnStatus' | 'updatedAt'
>;

/** One step the current states allow, ready to show as a menu row. */
export type QuickEditAction = {
  id: QuickEditActionId;
  label: string;
  destructive: boolean;
};

/** What the menu may offer: the allowed steps, or only open-detail and close when it must fail closed. */
export type QuickEditSelection =
  | { kind: 'actions'; actions: QuickEditAction[] }
  | { kind: 'detailOnly'; reason: QuickEditDetailOnlyReason };

/** Why the menu offers no step: the member lacks the permission, a state is unknown, or no step is open. */
export type QuickEditDetailOnlyReason =
  'noPermission' | 'unknownState' | 'noActions' | 'invalidRow';

/** The scope and row a menu was opened for; a press is honoured only while the live scope and row still match it. */
export type QuickEditTarget = {
  userId: string;
  workspaceId: string;
  /** The member's permissions as one sorted key, so any change in them ends the menu. */
  permissionKey: string;
  orderId: string;
  status: QuickEditOrderRow['status'];
  fulfilmentStatus: QuickEditOrderRow['fulfilmentStatus'];
  returnStatus: QuickEditOrderRow['returnStatus'];
  /** List snapshot marker, NOT an API version precondition. The parent must re-read current state before writes. */
  updatedAt: string;
};

/**
 * A local request the menu hands to its owner. Nothing is written, sent or shown as done here: the owner
 * must still run the step and show only what the server confirms. A cancel always carries
 * `confirmation: 'required'`, so it cannot be treated as a plain step.
 */
export type QuickEditIntent =
  | { kind: 'applyAction'; actionId: 'confirm' | 'process'; target: QuickEditTarget }
  | {
      kind: 'requestCancel';
      actionId: 'cancel';
      confirmation: 'required';
      target: QuickEditTarget;
    }
  | { kind: 'openDetail'; target: QuickEditTarget };

/** The press a menu row asks to turn into an intent. */
export type QuickEditRequest = { kind: 'action'; actionId: QuickEditActionId } | { kind: 'detail' };
