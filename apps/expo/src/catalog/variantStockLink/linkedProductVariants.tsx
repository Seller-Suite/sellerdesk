import { useApiClient } from '@repo/api-client';
import { Text } from '@repo/ui';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { StockHistory } from '@/inventory/stockHistory';
import { authClient } from '@/lib/authClient';
import type { PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { CatalogResults, CatalogSearch } from '../catalogResults';
import type { Product, Variant } from '../catalogRows';
import { useCatalogClientId, useCatalogVariants } from '../hooks';
import { VARIANT_STOCK_LINK_ENABLED, VARIANT_STOCK_LINK_LABELS } from './constants';
import type {
  CatalogConnectionProof,
  CatalogReadProof,
  VariantStockGate,
  VariantStockTarget,
} from './types';
import {
  describeVariantStockTarget,
  isLoadedVariant,
  resolveVariantStockGate,
  toVariantStockTarget,
} from './utils';
import { VariantStockLinkedRow } from './variantStockLinkedRow';

type LinkedProductVariantsProps = {
  scope: string;
  workspaceId: string;
  product: Product;
  visit: PrivateReadVisit;
  /** Only the staged host or test can supply an enabled gate and current proof. */
  enabled?: boolean;
  authorization?: CatalogReadProof | null;
  connection?: CatalogConnectionProof | null;
};

/** One variant's history from the existing stock-movement read, in the catalog's own authorization visit. */
function VariantStockHistoryPanel({
  gate,
  target,
  visit,
  onBack,
  isReadCurrent,
}: {
  gate: VariantStockGate;
  target: VariantStockTarget;
  visit: PrivateReadVisit;
  onBack: () => void;
  isReadCurrent: () => boolean;
}) {
  const client = useApiClient();
  return (
    <View className="min-h-0 flex-1">
      <Text className="mb-2 text-muted-foreground" numberOfLines={2}>
        {VARIANT_STOCK_LINK_LABELS.context} {describeVariantStockTarget(target)}
      </Text>
      <StockHistory
        client={client}
        workspaceId={gate.workspaceId}
        variantId={target.id}
        scopeKey={gate.scopeKey}
        permissions={gate.permissions}
        authorizationVisit={visit}
        isReadCurrent={isReadCurrent}
        onBack={onBack}
      />
    </View>
  );
}

/** A new applied filter retires the previous variant query and callbacks; the search controls persist. */
function LinkedVariantPage({
  scope,
  workspaceId,
  product,
  visit,
  search,
  onOpen,
  isReadCurrent,
}: LinkedProductVariantsProps & {
  search: string;
  onOpen: (target: VariantStockTarget) => void;
  isReadCurrent: () => boolean;
}) {
  const { query, current, variants } = useCatalogVariants(
    scope,
    workspaceId,
    search,
    product.id,
    visit,
    isReadCurrent
  );
  // Only the latest committed render's callbacks may act, so a retained press cannot open history.
  const generation = {};
  const latest = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = generation;
    return () => {
      latest.current = undefined;
    };
  });
  /** Opens history only for a row still in the current, settled, authorized page. */
  function openHistory(variant: Variant) {
    if (latest.current !== generation || !isReadCurrent() || !current()) return;
    if (!query.isSuccess || query.isFetching || !isLoadedVariant(variants, variant)) return;
    onOpen(toVariantStockTarget(variant));
  }
  if (!isReadCurrent()) return null;
  return (
    <CatalogResults
      label="Variants"
      items={Array.from(variants.values())}
      pending={query.isPending}
      failed={query.isError}
      refreshing={query.isRefetching}
      more={query.hasNextPage}
      loadingMore={query.isFetchingNextPage}
      errorMessage="Could not load inventory."
      emptyTitle={search ? 'No matching variants' : 'No active variants'}
      emptyMessage={
        search ? 'Try a different name or SKU.' : 'Active product variants will appear here.'
      }
      onRetry={() => {
        if (latest.current === generation && current()) void query.refetch();
      }}
      onMore={() => {
        if (latest.current === generation && current() && query.hasNextPage && !query.isError)
          void query.fetchNextPage();
      }}
      renderRow={(variant) => (
        <VariantStockLinkedRow variant={variant} onOpen={() => openHistory(variant)} />
      )}
    />
  );
}

/**
 * The private view for one authorization identity. It is keyed by the gate's scope key, so any change of
 * session, user, workspace, permissions or client discards its search text, open history and queries.
 */
function GatedLinkedVariants({
  gate,
  workspaceId,
  product,
  visit,
  readCurrent,
}: LinkedProductVariantsProps & { gate: VariantStockGate; readCurrent: () => boolean }) {
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState<VariantStockTarget>();
  // This opening owns its own lifetime; a same-identity reappearance is a different mount.
  const live = useRef(true);
  const latestProof = useRef(readCurrent);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    latestProof.current = readCurrent;
  }, [readCurrent]);
  const isReadCurrent = useCallback(() => live.current && latestProof.current(), []);
  const generation = {};
  const committed = useRef<object | null>(null);
  useLayoutEffect(() => {
    committed.current = generation;
    return () => {
      committed.current = null;
    };
  });
  /** Only an action from the latest committed render of the live proof may change this view. */
  function canAct() {
    return committed.current === generation && isReadCurrent();
  }
  if (target)
    return (
      <VariantStockHistoryPanel
        gate={gate}
        target={target}
        visit={visit}
        isReadCurrent={isReadCurrent}
        onBack={() => {
          if (canAct()) setTarget((open) => (open === target ? undefined : open));
        }}
      />
    );
  return (
    <>
      <CatalogSearch
        label="Search variants or SKU"
        search={search}
        onSearch={(value) => {
          if (canAct()) setSearch(value);
        }}
      />
      <Text className="mb-2 text-muted-foreground">
        Stock reflects the latest loaded inventory snapshot.
      </Text>
      <LinkedVariantPage
        key={search}
        {...{ scope: gate.scopeKey, workspaceId, product, visit, search }}
        isReadCurrent={isReadCurrent}
        onOpen={(next) => {
          if (canAct()) setTarget(next);
        }}
      />
    </>
  );
}

/**
 * Drop-in replacement for the catalog's product-variant list that adds a read-only stock-history link per
 * variant. History opens in place and never changes stock. Without a settled coherent session, a ready
 * selection of the same workspace, products.read and the current client, it renders no rows and starts no
 * read; a refusal in the shared visit removes the view for good.
 */
export function LinkedProductVariants(props: LinkedProductVariantsProps) {
  const session = authClient.useSession();
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const client = useApiClient();
  const clientId = useCatalogClientId();
  const enabled = props.enabled ?? VARIANT_STOCK_LINK_ENABLED;
  const input = {
    enabled,
    session,
    selectedWorkspace,
    isSelectionReady,
    workspaceId: props.workspaceId,
    catalogScope: props.scope,
    client,
    clientId,
    authorization: props.authorization ?? null,
    connection: props.connection ?? null,
  };
  const gate = resolveVariantStockGate(input);
  if (props.visit.refused || !enabled) return null;
  if (!gate)
    return (
      <Text
        accessibilityRole="progressbar"
        accessibilityState={{ busy: true }}
        accessibilityLiveRegion="polite"
      >
        Loading catalog…
      </Text>
    );
  /** Current proof is checked before and after every read, independent of a retained render. */
  const readCurrent = () =>
    props.visit.isCurrent() && resolveVariantStockGate(input)?.scopeKey === gate.scopeKey;
  return (
    <GatedLinkedVariants
      key={JSON.stringify([gate.scopeKey, props.product.id])}
      gate={gate}
      {...props}
      readCurrent={readCurrent}
    />
  );
}
