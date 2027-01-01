import { createScopedApiClient, type ApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import { Button, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { useInventoryReadAdmission } from './readAdmission';
import { createStockAdjustmentSubmission } from './stockAdjustmentSubmission/stockAdjustmentSubmission';
import { StockHistory } from './stockHistory';
import { StockWorkspace, type StockVariant } from './stockWorkspace';
import {
  createStockAdjustmentConnectionProof,
  isStockAdjustmentHostAvailable,
} from './stockAdjustmentMount/utils';

type HistorySelection = { variantId?: string };

/** Private view ownership is published only by the commit and retired synchronously by navigation. */
function createViewGate() {
  let current: object | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(next: object | null) {
      if (next === current) return;
      current = next;
      listeners.forEach((listener) => listener());
    },
  };
}
const unavailable = () => null;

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
  opening,
  admissionCurrent,
}: {
  client: ApiClient;
  workspaceId: string;
  scopeKey: string;
  permissions: readonly Permission[];
  opening: string | null;
  admissionCurrent: () => boolean;
}) {
  const [history, setHistory] = useState<HistorySelection>();
  const [previousOpening, setPreviousOpening] = useState(opening);
  // A new exact opening forgets private view selection, even if React batched an outage.
  if (previousOpening !== opening) {
    setPreviousOpening(opening);
    if (history) setHistory(undefined);
  }
  // One coordinator per authenticated scope; it outlives each dialog so an unresolved attempt keeps blocking writes.
  const [adjustmentOwner] = useState(createStockAdjustmentSubmission);
  // The staged write connection remains independent and hard-off as before.
  const [adjustmentConnection] = useState(createStockAdjustmentConnectionProof);
  const queryClient = useQueryClient();
  const visit = usePrivateReadVisit(() => {
    setHistory(undefined);
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  const { refused, isCurrent } = visit;
  const view = useMemo(
    () => ({ kind: history ? 'history' : 'stock', opening }),
    [history, opening]
  );
  const [viewGate] = useState(createViewGate);
  const committedView = useSyncExternalStore(viewGate.subscribe, viewGate.getSnapshot, unavailable);
  const ready = opening !== null && admissionCurrent();
  useLayoutEffect(() => {
    if (!ready || refused) return;
    // The child must not mount a private query observer before its exact view registration commits.
    viewGate.publish(view);
    return () => {
      if (viewGate.getSnapshot() === view) viewGate.publish(null);
    };
  }, [ready, refused, view, viewGate]);
  const readCurrent = useCallback(
    () =>
      ready &&
      admissionCurrent() &&
      isCurrent() &&
      viewGate.getSnapshot() === view &&
      committedView === view,
    [ready, admissionCurrent, isCurrent, view, committedView, viewGate]
  );
  const readClient = useMemo(
    () => createScopedApiClient(client, readCurrent),
    [client, readCurrent]
  );
  const readAuthority = useMemo(
    () => (readClient ? { client: readClient, isCurrent: readCurrent, scopeKey } : null),
    [readClient, readCurrent, scopeKey]
  );
  function openHistory(variant?: StockVariant) {
    if (!readCurrent() || view.kind !== 'stock') return;
    // Retire every retained stock callback and in-flight read before React commits history.
    viewGate.publish(null);
    setHistory({ variantId: variant?.id });
  }
  if (!ready) return <LoadingInventory />;
  if (refused) return <AccessDenied />;
  if (!readCurrent() || !readClient || !readAuthority) return <LoadingInventory />;
  if (history) {
    return (
      <StockHistory
        key={opening}
        client={readClient}
        workspaceId={workspaceId}
        scopeKey={scopeKey}
        permissions={permissions}
        variantId={history.variantId}
        authorizationVisit={visit}
        isReadCurrent={readCurrent}
        onBack={() => {
          if (readCurrent() && view.kind === 'history') {
            viewGate.publish(null);
            setHistory(undefined);
          }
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
        key={opening}
        readAuthority={readAuthority}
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
  const admission = useInventoryReadAdmission();
  const { client, selectedWorkspace, session } = admission;
  const { data } = session;
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  if (!data?.user.id || !data.session?.id || !selectedWorkspace) return <LoadingInventory />;
  const { id: workspaceId, permissions } = selectedWorkspace;
  if (!permissions.includes('products.read'))
    return admission.isCurrent() ? <AccessDenied /> : <LoadingInventory />;
  const scopeKey = JSON.stringify([
    data.user.id,
    data.session.id,
    revision,
    workspaceId,
    [...permissions].sort(),
    admission.selectionVisit,
  ]);
  return (
    <ScopedInventory
      key={scopeKey}
      client={client}
      workspaceId={workspaceId}
      scopeKey={scopeKey}
      permissions={permissions}
      opening={admission.opening}
      admissionCurrent={admission.isCurrent}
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
