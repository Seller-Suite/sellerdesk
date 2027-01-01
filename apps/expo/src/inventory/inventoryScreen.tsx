import { useApiClient, type ApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { createStockAdjustmentSubmission } from './stockAdjustmentSubmission/stockAdjustmentSubmission';
import { StockHistory } from './stockHistory';
import { StockWorkspace, type StockVariant } from './stockWorkspace';
import {
  createStockAdjustmentConnectionProof,
  isStockAdjustmentHostAvailable,
} from './stockAdjustmentMount/utils';
import { isInventorySessionCoherent } from './utils';

type HistorySelection = { variantId?: string };

function AccessDenied() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert">You do not have access to inventory in this workspace.</Text>
    </View>
  );
}

/** A denied stock or history read closes both views until the authenticated scope actually changes. */
function ScopedInventory({
  client,
  workspaceId,
  scopeKey,
  permissions,
  ready,
}: {
  client: ApiClient;
  workspaceId: string;
  scopeKey: string;
  permissions: readonly Permission[];
  ready: boolean;
}) {
  const [history, setHistory] = useState<HistorySelection>();
  // One coordinator per authenticated scope; it outlives each dialog so an unresolved attempt keeps blocking writes.
  const [adjustmentOwner] = useState(createStockAdjustmentSubmission);
  // One connection proof per scope, so the capability reader's attempt identity is stable across renders.
  const [adjustmentConnection] = useState(createStockAdjustmentConnectionProof);
  const queryClient = useQueryClient();
  const visit = usePrivateReadVisit(() => {
    setHistory(undefined);
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  const { refused, isCurrent } = visit;
  const currentView = useRef<'stock' | 'history' | 'denied' | undefined>(undefined);
  useLayoutEffect(() => {
    currentView.current = !ready ? undefined : refused ? 'denied' : history ? 'history' : 'stock';
    return () => {
      currentView.current = undefined;
    };
  }, [refused, history, ready]);
  const openHistory = useCallback(
    (variant?: StockVariant) => {
      if (!isCurrent() || currentView.current !== 'stock') return;
      setHistory({ variantId: variant?.id });
    },
    [isCurrent]
  );
  // Keep the denial latch for the retained authorization identity, but no history selection or
  // query view survives a temporary readiness outage.
  if (!ready) {
    if (history) setHistory(undefined);
    return <LoadingInventory />;
  }
  if (refused) return <AccessDenied />;
  if (history) {
    return (
      <StockHistory
        client={client}
        workspaceId={workspaceId}
        scopeKey={scopeKey}
        permissions={permissions}
        variantId={history.variantId}
        authorizationVisit={visit}
        onBack={() => {
          if (isCurrent() && currentView.current === 'history') setHistory(undefined);
        }}
      />
    );
  }
  return (
    <View className="min-h-0 flex-1 bg-background">
      <View className="items-end px-4 pt-4 lg:px-6">
        <Button label="View all stock history" variant="secondary" onPress={() => openHistory()} />
      </View>
      <StockWorkspace
        actions={{ onViewHistory: openHistory }}
        adjustment={
          isStockAdjustmentHostAvailable()
            ? { owner: adjustmentOwner, connection: adjustmentConnection }
            : undefined
        }
        authorizationVisit={visit}
      />
    </View>
  );
}

/** The route owns a session-, client-, workspace- and permission-bound instance. No selection goes in a URL. */
export function InventoryScreen() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const session = authClient.useSession();
  const { data } = session;
  const client = useApiClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  const ready = isInventorySessionCoherent(session) && isSelectionReady;
  if (!data?.user.id || !data.session?.id || !selectedWorkspace) return <LoadingInventory />;
  const { id: workspaceId, permissions } = selectedWorkspace;
  if (!permissions.includes('products.read'))
    return ready ? <AccessDenied /> : <LoadingInventory />;
  const scopeKey = JSON.stringify([
    data.user.id,
    data.session.id,
    revision,
    workspaceId,
    [...permissions].sort(),
  ]);
  return (
    <ScopedInventory
      key={scopeKey}
      client={client}
      workspaceId={workspaceId}
      scopeKey={scopeKey}
      permissions={permissions}
      ready={ready}
    />
  );
}

function LoadingInventory() {
  return (
    <View className="p-4">
      <Text>Loading inventory…</Text>
    </View>
  );
}
