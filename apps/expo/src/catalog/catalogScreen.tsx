import { Button, Text } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { type PrivateReadVisit, usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { CatalogResults, CatalogSearch } from './catalogResults';
import { CatalogProductRow, CatalogVariantRow, type Product } from './catalogRows';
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
  const [search, setSearch] = useState('');
  return (
    <>
      <CatalogSearch
        label="Search products or SKU"
        search={search}
        onSearch={(value) => {
          if (visit.isCurrent() && (isReadCurrent?.() ?? true)) setSearch(value);
        }}
      />
      <ProductPage key={search} {...{ scope, workspaceId, onOpen, visit, search, isReadCurrent }} />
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
}: {
  scope: string;
  workspaceId: string;
  product: Product;
  visit: PrivateReadVisit;
}) {
  const [search, setSearch] = useState('');
  return (
    <>
      <CatalogSearch
        label="Search variants or SKU"
        search={search}
        onSearch={(value) => {
          if (visit.isCurrent()) setSearch(value);
        }}
      />
      <Text className="mb-2 text-muted-foreground">
        Stock reflects the latest loaded inventory snapshot.
      </Text>
      <VariantPage key={search} {...{ scope, workspaceId, product, visit, search }} />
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
}: React.ComponentProps<typeof ProductVariants> & { search: string }) {
  const { query, current, variants } = useCatalogVariants(
    scope,
    workspaceId,
    search,
    product.id,
    visit
  );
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
}: {
  workspaceId: string;
  scope: string;
  ready: boolean;
  linkAdmission?: LinkAdmission;
}) {
  const [product, setProduct] = useState<Product>();
  const [lastOpening, setLastOpening] = useState(linkAdmission?.opening);
  // Retire the selected product and its reads on a new authorization stretch, even if React
  // never rendered the intermediate disconnected or unsettled state. Retain the visit's denial.
  if (lastOpening !== linkAdmission?.opening) {
    setLastOpening(linkAdmission?.opening);
    if (product) setProduct(undefined);
  }
  const visit = usePrivateReadVisit(() => setProduct(undefined));
  const renderToken = {};
  const committed = useRef<object | null>(null);
  useLayoutEffect(() => {
    committed.current = renderToken;
    return () => {
      committed.current = null;
    };
  });
  // Only the staged path adds a current connection/ownership check; ordinary existing views are unchanged.
  const staged = VARIANT_STOCK_LINK_ENABLED && linkAdmission !== undefined;
  function stagedReadCurrent() {
    return (
      ready &&
      visit.isCurrent() &&
      linkAdmission?.selectionCurrent() === true &&
      linkAdmission?.connectionOverride?.isCurrent() === true
    );
  }
  /** Refuses retained navigation callbacks even within the same authorization visit. */
  function canNavigate() {
    return (
      committed.current === renderToken &&
      ready &&
      visit.isCurrent() &&
      (!staged || stagedReadCurrent())
    );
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
              if (canNavigate())
                setProduct((current) => (current === product ? undefined : current));
            }}
          />
          <Text accessibilityRole="header" variant="title" className="my-3" numberOfLines={2}>
            {product.name}
          </Text>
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
            />
          )}
        </>
      ) : (
        <>
          <Text accessibilityRole="header" variant="title">
            Products
          </Text>
          <Products
            key={linkAdmission?.opening}
            scope={scope}
            visit={visit}
            workspaceId={workspaceId}
            isReadCurrent={staged ? stagedReadCurrent : undefined}
            onOpen={(next) => {
              if (canNavigate()) setProduct(next);
            }}
          />
        </>
      )}
    </View>
  );
}

/** Reads only with authenticated active workspace selection and catalog read permission. */
export function CatalogScreen() {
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
