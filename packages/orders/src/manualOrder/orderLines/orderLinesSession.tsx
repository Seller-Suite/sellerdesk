import { Text } from '@repo/ui';
import { useReducer } from 'react';

import { buildAccessScopeKey } from '../../utils';
import { ORDER_LINES_COPY as copy } from './constants';
import { createDraftOrderLines, projectDraftOrderLines, reduceDraftOrderLines } from './state';
import type { DraftOrderLinesController, ManualOrderLinesSessionProps } from './types';

/** A mounted session owns its reducer and exposes a controller for the independent product picker and line editor. */
function DraftLinesSessionContent({ children }: Pick<ManualOrderLinesSessionProps, 'children'>) {
  const [state, dispatch] = useReducer(reduceDraftOrderLines, undefined, createDraftOrderLines);
  const controller: DraftOrderLinesController = {
    state,
    projection: projectDraftOrderLines(state),
    select: (selection) => dispatch({ type: 'select', selection }),
    refresh: (selection) => dispatch({ type: 'refresh', selection }),
    changeQuantity: (variantId, text) => dispatch({ type: 'quantity', variantId, text }),
    remove: (variantId) => dispatch({ type: 'remove', variantId }),
    reset: () => dispatch({ type: 'reset' }),
  };
  return children(controller);
}

/** Unmounts draft data when closed, denied or identity/permission scope changes. No old draft crosses scopes. */
export function ManualOrderLinesSession({
  workspace,
  open,
  children,
}: ManualOrderLinesSessionProps) {
  if (!open) return null;
  const canEdit =
    workspace.userId.trim().length > 0 &&
    workspace.workspaceId.trim().length > 0 &&
    workspace.permissions.includes('products.read') &&
    workspace.permissions.includes('orders.create');
  if (!canEdit)
    return (
      <Text variant="body" className="text-muted-foreground" testID="manual-order-lines-no-access">
        {copy.denied}
      </Text>
    );
  return (
    <DraftLinesSessionContent key={buildAccessScopeKey(workspace)}>
      {children}
    </DraftLinesSessionContent>
  );
}
