import { useApiClient } from '@repo/api-client';
import { Button, Text } from '@repo/ui';
import { useLayoutEffect, useReducer, useRef, useState } from 'react';
import { View } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useInboxActionOpening, type InboxActionOpening } from '@/inbox/received/actionOpening';
import { type PrivateReadVisit, usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { CatalogResults, CatalogSearch } from './catalogResults';
import { CatalogProductRow, CatalogVariantRow, type Product } from './catalogRows';
import { catalogOpeningId, useCatalogSelectionVisit } from './readAuthority';
import {
  SelectedProductMetadataDetails,
  type ProductMetadataActor,
} from './productMetadataEdit/selectedProductMetadataDetails';
import { ProductMetadataVisitOwner } from './productMetadataEdit/stagedProductMetadataEntry';
import { useCatalogClientId, useCatalogProducts, useCatalogVariants } from './hooks';
import {
  catalogReadScope,
  isCatalogReadSettled,
  StagedVariantStockEntry,
  VARIANT_STOCK_LINK_ENABLED,
  useVariantStockConnection,
  type CatalogConnectionProof,
} from './variantStockLink';
import { useVariantStockAdmission } from './variantStockLink/admission';

/** The central host supplies exact current workspace-list ownership after W20/W30. */
type LinkAdmission = {
  selectionCurrent: () => boolean;
  connectionOverride: CatalogConnectionProof;
  opening: string;
};

/** Active product catalog with separate product-level search and cursor paging. */
function Products({
  scope,
  workspaceId,
  onOpen,
  visit,
  isReadCurrent,
}: {
  scope: string;
  workspaceId: string;
  onOpen: (product: Product) => void;
  visit: PrivateReadVisit;
  isReadCurrent?: () => boolean;
}) {
  const [filter, setFilter] = useState({ search: '', epoch: 0 });
  const currentFilter = useRef(filter);
  const search = filter.search;
  const pageCurrent = () =>
    currentFilter.current === filter && visit.isCurrent() && (isReadCurrent?.() ?? true);
  return (
    <>
      <CatalogSearch
        label="Search products or SKU"
        search={search}
        onSearch={(value) => {
          if (!pageCurrent() || value === search) return;
          const next = { search: value, epoch: filter.epoch + 1 };
          currentFilter.current = next;
          setFilter(next);
        }}
      />
      <ProductPage
        key={filter.epoch}
        {...{ scope, workspaceId, onOpen, visit, search }}
        isReadCurrent={pageCurrent}
      />
    </>
  );
}

/** A new applied filter retires the previous query and row callbacks; the search controls persist. */
function ProductPage({
  scope,
  workspaceId,
  search,
  onOpen,
  visit,
  isReadCurrent,
}: React.ComponentProps<typeof Products> & { search: string }) {
  const { query, current, products } = useCatalogProducts(
    scope,
    workspaceId,
    search,
    visit,
    isReadCurrent
  );
  if (isReadCurrent && !isReadCurrent()) return null;
  return (
    <>
      <CatalogResults
        label="Products"
        items={Array.from(products.values())}
        pending={query.isPending}
        failed={query.isError}
        refreshing={query.isRefetching}
        more={query.hasNextPage}
        loadingMore={query.isFetchingNextPage}
        errorMessage="Could not load products."
        emptyTitle={search ? 'No matching products' : 'No products yet'}
        emptyMessage={
          search
            ? 'Try a different product name or SKU.'
            : 'Active catalog products will appear here.'
        }
        onRetry={() => {
          if (current()) void query.refetch();
        }}
        onMore={() => {
          if (current() && query.hasNextPage && !query.isError) void query.fetchNextPage();
        }}
        renderRow={(product) => (
          <CatalogProductRow
            product={product}
            onOpen={() => {
              if (current() && products.get(product.id) === product) onOpen(product);
            }}
          />
        )}
      />
    </>
  );
}

/** Product-specific variants remain in Products; workspace stock has its own route. */
function ProductVariants({
  scope,
  workspaceId,
  product,
  visit,
  isReadCurrent,
}: {
  scope: string;
  workspaceId: string;
  product: Product;
  visit: PrivateReadVisit;
  isReadCurrent?: () => boolean;
}) {
  const [filter, setFilter] = useState({ search: '', epoch: 0 });
  const currentFilter = useRef(filter);
  const search = filter.search;
  const pageCurrent = () =>
    currentFilter.current === filter && visit.isCurrent() && (isReadCurrent?.() ?? true);
  return (
    <>
      <CatalogSearch
        label="Search variants or SKU"
        search={search}
        onSearch={(value) => {
          if (!pageCurrent() || value === search) return;
          const next = { search: value, epoch: filter.epoch + 1 };
          currentFilter.current = next;
          setFilter(next);
        }}
      />
      <Text className="mb-2 text-muted-foreground">
        Stock reflects the latest loaded inventory snapshot.
      </Text>
      <VariantPage
        key={filter.epoch}
        {...{ scope, workspaceId, product, visit, search }}
        isReadCurrent={pageCurrent}
      />
    </>
  );
}

/** A new applied filter retires the previous variant query and callbacks; the search controls persist. */
function VariantPage({
  scope,
  workspaceId,
  product,
  visit,
  search,
  isReadCurrent,
}: React.ComponentProps<typeof ProductVariants> & { search: string }) {
  const { query, current, variants } = useCatalogVariants(
    scope,
    workspaceId,
    search,
    product.id,
    visit,
    isReadCurrent
  );
  if (isReadCurrent && !isReadCurrent()) return null;
  return (
    <>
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
          if (current()) void query.refetch();
        }}
        onMore={() => {
          if (current() && query.hasNextPage && !query.isError) void query.fetchNextPage();
        }}
        renderRow={(variant) => <CatalogVariantRow variant={variant} />}
      />
    </>
  );
}

/** Remounts on privacy scope changes, including session and transport. */
function WorkspaceCatalog({
  workspaceId,
  scope,
  ready,
  linkAdmission,
  readOpening,
  metadataActor,
}: {
  workspaceId: string;
  scope: string;
  ready: boolean;
  linkAdmission?: LinkAdmission;
  readOpening?: InboxActionOpening;
  metadataActor?: ProductMetadataActor;
}) {
  const [metadataOwner] = useState(() => new ProductMetadataVisitOwner());
  const [product, setProduct] = useState<Product>();
  const liveProduct = useRef<Product | undefined>(undefined);
  function chooseProduct(next?: Product) {
    liveProduct.current = next;
    setProduct(next);
  }
  const openingId = readOpening ? catalogOpeningId(readOpening) : linkAdmission?.opening;
  const [lastOpening, setLastOpening] = useState(openingId);
  // Retire the selected product and its reads on a new authorization stretch, even if React
  // never rendered the intermediate disconnected or unsettled state. Retain the visit's denial.
  if (lastOpening !== openingId) {
    setLastOpening(openingId);
    if (product) setProduct(undefined);
  }
  const visit = usePrivateReadVisit(() => chooseProduct(undefined));
  const renderToken = {};
  const committed = useRef<object | null>(null);
  useLayoutEffect(() => {
    liveProduct.current = product;
    committed.current = renderToken;
    return () => {
      committed.current = null;
    };
  });
  const staged = VARIANT_STOCK_LINK_ENABLED && linkAdmission !== undefined;
  function stagedReadCurrent() {
    return (
      ready &&
      visit.isCurrent() &&
      linkAdmission?.selectionCurrent() === true &&
      linkAdmission?.connectionOverride?.isCurrent() === true
    );
  }
  function readCurrent() {
    return (
      ready &&
      visit.isCurrent() &&
      liveProduct.current === product &&
      (staged ? stagedReadCurrent() : readOpening?.isCurrent() === true)
    );
  }
  /** Refuses retained navigation callbacks even within the same authorization visit. */
  function canNavigate() {
    return committed.current === renderToken && readCurrent();
  }
  // Keep only the authorization visit while a retained session is being revalidated.
  // Unmount all query views and forget their selected product.
  if (!ready) {
    if (product) setProduct(undefined);
    return <LoadingCatalog />;
  }
  if (visit.refused) return <AccessDenied />;
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      {product ? (
        <>
          <Button
            label="Back to products"
            variant="secondary"
            onPress={() => {
              if (canNavigate()) chooseProduct(undefined);
            }}
          />
          <Text accessibilityRole="header" variant="title" className="my-3" numberOfLines={2}>
            {product.name}
          </Text>
          {readOpening && metadataActor ? (
            <SelectedProductMetadataDetails
              key={'metadata:' + product.id}
              product={product}
              actor={metadataActor}
              opening={readOpening}
              isSelectedCurrent={readCurrent}
              visit={visit}
              owner={metadataOwner}
            />
          ) : null}
          {VARIANT_STOCK_LINK_ENABLED && linkAdmission ? (
            <StagedVariantStockEntry
              key={product.id}
              enabled={VARIANT_STOCK_LINK_ENABLED}
              scope={scope}
              workspaceId={workspaceId}
              product={product}
              visit={visit}
              opening={linkAdmission.opening}
              selectionCurrent={linkAdmission.selectionCurrent}
              connectionOverride={linkAdmission.connectionOverride}
            />
          ) : (
            <ProductVariants
              key={product.id}
              scope={scope}
              workspaceId={workspaceId}
              product={product}
              visit={visit}
              isReadCurrent={readCurrent}
            />
          )}
        </>
      ) : (
        <>
          <Text accessibilityRole="header" variant="title">
            Products
          </Text>
          <Products
            key={openingId}
            scope={scope}
            visit={visit}
            workspaceId={workspaceId}
            isReadCurrent={readCurrent}
            onOpen={(next) => {
              if (canNavigate()) chooseProduct(next);
            }}
          />
        </>
      )}
    </View>
  );
}

/** Reads only with authenticated active workspace selection and catalog read permission. */
export function CatalogScreen() {
  return VARIANT_STOCK_LINK_ENABLED ? <StagedCatalogScreen /> : <OrdinaryCatalogScreen />;
}

/** The existing default-off stock-link route still needs actual private read authority. */
function OrdinaryCatalogScreen() {
  const client = useApiClient();
  const clientId = useCatalogClientId();
  const root = useRootSessionDispatch();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const session = authClient.useSession();
  const userId = session.data?.user?.id ?? '';
  const sessionId = session.data?.session?.id ?? '';
  const workspaceId = selectedWorkspace?.id ?? '';
  const fingerprint = selectedWorkspace?.permissions.slice().sort().join(',') ?? '';
  const { opening } = useInboxActionOpening(client, {
    userId,
    sessionId,
    workspaceId,
    permissionFingerprint: fingerprint,
  });
  const semanticSelection = useCatalogSelectionVisit(selectionProof);
  const settled = isCatalogReadSettled(session, isSelectionReady);
  const ready = settled && opening.isCurrent();
  const [, recheck] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    // Root commit may happen in the parent layout effect after this child rendered.
    let mounted = true;
    if (settled && !ready)
      queueMicrotask(() => {
        if (mounted && opening.isCurrent()) recheck();
      });
    return () => {
      mounted = false;
    };
  }, [opening, settled, ready]);
  const nextScope =
    ready && selectedWorkspace && clientId !== undefined
      ? JSON.stringify([
          catalogReadScope(sessionId, userId, workspaceId, selectedWorkspace.permissions, clientId),
          root?.proof?.identityEpoch,
          semanticSelection,
        ])
      : null;
  // A transient loss keeps only the original visit's refusal latch. No rows are mounted.
  const [prior, setPrior] = useState<{ scope: string; workspaceId: string } | null>(null);
  if (nextScope && prior?.scope !== nextScope) {
    setPrior({ scope: nextScope, workspaceId });
  }
  if (ready && !selectedWorkspace?.permissions.includes('products.read')) return <AccessDenied />;
  const route = nextScope ? { scope: nextScope, workspaceId } : prior;
  if (!route) return <LoadingCatalog />;
  return (
    <WorkspaceCatalog
      key={route.scope}
      scope={route.scope}
      workspaceId={route.workspaceId}
      ready={ready && nextScope === route.scope}
      readOpening={opening}
      metadataActor={{
        userId,
        sessionId,
        workspaceId: route.workspaceId,
        permissionFingerprint: fingerprint,
      }}
    />
  );
}

function StagedCatalogScreen() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const session = authClient.useSession();
  const { data, isPending, error } = session;
  const clientId = useCatalogClientId();
  const admission = useVariantStockAdmission(
    VARIANT_STOCK_LINK_ENABLED,
    data?.user?.id,
    data?.session?.id
  );
  const connection = useVariantStockConnection(VARIANT_STOCK_LINK_ENABLED);
  const opening =
    admission.opening !== null &&
    connection.generation !== null &&
    connection.generation !== undefined
      ? JSON.stringify([admission.opening, connection.generation])
      : null;
  const linkAdmission: LinkAdmission | undefined =
    VARIANT_STOCK_LINK_ENABLED && opening !== null
      ? { opening, selectionCurrent: admission.isCurrent, connectionOverride: connection }
      : undefined;
  // Preserve the existing ordinary route when the staged feature is off. Opt-in never falls back
  // to an unguarded variant read: missing root, selection or web connection keeps the route covered.
  const ready = VARIANT_STOCK_LINK_ENABLED
    ? isCatalogReadSettled(session, isSelectionReady) &&
      linkAdmission !== undefined &&
      admission.isCurrent() &&
      connection.ready &&
      connection.isCurrent()
    : !isPending && !error && isSelectionReady;
  if (!data?.session?.id || !data?.user.id || !selectedWorkspace || clientId === undefined)
    return <LoadingCatalog />;
  if (!selectedWorkspace.permissions.includes('products.read'))
    return ready ? <AccessDenied /> : <LoadingCatalog />;
  const scope = catalogReadScope(
    data.session.id,
    data.user.id,
    selectedWorkspace.id,
    selectedWorkspace.permissions,
    clientId
  );
  return (
    <WorkspaceCatalog
      key={scope}
      scope={scope}
      workspaceId={selectedWorkspace.id}
      ready={ready}
      linkAdmission={linkAdmission}
    />
  );
}

function LoadingCatalog() {
  return (
    <View className="p-4">
      <Text
        accessibilityRole="progressbar"
        accessibilityState={{ busy: true }}
        accessibilityLiveRegion="polite"
      >
        Loading catalog…
      </Text>
    </View>
  );
}

/** Use the same non-retryable message for local and server access loss. */
function AccessDenied() {
  return (
    <View className="p-4">
      <Text accessibilityRole="alert" accessibilityLiveRegion="assertive">
        You do not have access to products in this workspace.
      </Text>
    </View>
  );
}
