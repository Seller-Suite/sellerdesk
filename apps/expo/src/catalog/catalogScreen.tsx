import { Button, Text } from '@repo/ui';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { CatalogResults, CatalogSearch } from './catalogResults';
import { CatalogProductRow, CatalogVariantRow, type Product } from './catalogRows';
import { useCatalogProducts, useCatalogVariants } from './hooks';

type Scope = { userId: string; workspaceId: string };

/** Active product catalog with separate product-level search and cursor paging. */
function Products({ userId, workspaceId, onOpen }: Scope & { onOpen: (product: Product) => void }) {
  const [search, setSearch] = useState('');
  const query = useCatalogProducts(userId, workspaceId, search);
  return (
    <>
      <CatalogSearch label="Search products or SKU" search={search} onSearch={setSearch} />
      <CatalogResults
        items={query.data?.pages.flatMap((page) => page.items) ?? []}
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
        onRetry={() => void query.refetch()}
        onMore={() => void query.fetchNextPage()}
        renderRow={(product) => (
          <CatalogProductRow product={product} onOpen={() => onOpen(product)} />
        )}
      />
    </>
  );
}

/** Inventory list for all active variants, or only those in the selected product. */
function Inventory({ userId, workspaceId, product }: Scope & { product?: Product }) {
  const [search, setSearch] = useState('');
  const query = useCatalogVariants(userId, workspaceId, search, product?.id);
  return (
    <>
      <CatalogSearch label="Search variants or SKU" search={search} onSearch={setSearch} />
      <Text className="mb-2 text-muted-foreground">
        Stock reflects the latest loaded inventory snapshot.
      </Text>
      <CatalogResults
        items={query.data?.pages.flatMap((page) => page.items) ?? []}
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
        onRetry={() => void query.refetch()}
        onMore={() => void query.fetchNextPage()}
        renderRow={(variant) => <CatalogVariantRow variant={variant} />}
      />
    </>
  );
}

/** Remounts when user or workspace changes; product selection and search cannot cross tenants. */
function WorkspaceCatalog({ userId, workspaceId }: Scope) {
  const [tab, setTab] = useState<'products' | 'inventory'>('products');
  const [product, setProduct] = useState<Product>();
  return (
    <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
      {product ? (
        <>
          <Button
            label="Back to products"
            variant="secondary"
            onPress={() => setProduct(undefined)}
          />
          <Text accessibilityRole="header" variant="title" className="my-3" numberOfLines={2}>
            {product.name}
          </Text>
          <Inventory key={product.id} userId={userId} workspaceId={workspaceId} product={product} />
        </>
      ) : (
        <>
          <Text accessibilityRole="header" variant="title">
            Products &amp; Inventory
          </Text>
          <View className="my-3 flex-row gap-2">
            {(['products', 'inventory'] as const).map((value) => (
              <Pressable
                key={value}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === value }}
                className={`min-h-10 justify-center rounded-full border border-border px-4 ${tab === value ? 'bg-accent' : 'bg-card'}`}
                onPress={() => setTab(value)}
              >
                <Text>{value === 'products' ? 'Products' : 'Inventory'}</Text>
              </Pressable>
            ))}
          </View>
          {tab === 'products' ? (
            <Products userId={userId} workspaceId={workspaceId} onOpen={setProduct} />
          ) : (
            <Inventory userId={userId} workspaceId={workspaceId} />
          )}
        </>
      )}
    </View>
  );
}

/** Reads only with authenticated active workspace selection and catalog read permission. */
export function CatalogScreen() {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data } = authClient.useSession();
  if (!isSelectionReady || !data?.user.id || !selectedWorkspace)
    return (
      <View className="p-4">
        <Text>Loading catalog…</Text>
      </View>
    );
  if (!selectedWorkspace.permissions.includes('products.read'))
    return (
      <View className="p-4">
        <Text accessibilityRole="alert">You do not have access to products in this workspace.</Text>
      </View>
    );
  return (
    <WorkspaceCatalog
      key={`${data.user.id}:${selectedWorkspace.id}`}
      userId={data.user.id}
      workspaceId={selectedWorkspace.id}
    />
  );
}
