import {
  listCatalogVariants,
  useApiClient,
  type ApiClient,
  type CatalogVariantsPage,
} from '@repo/api-client';
import { Box, Button, Card, Pressable, SkeletonRow, Text, TextInput } from '@repo/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { buildAccessScopeKey, isAccessLostError } from '../../utils';
import {
  PRODUCT_PICKER_PAGE_SIZE,
  PRODUCT_PICKER_SEARCH_MAX,
  PRODUCT_PICKER_STRINGS as copy,
} from './constants';
import type { ManualOrderProductPickerProps, ProductPickerVariant } from './types';

type PageRequest = { cursor?: string };
type PageState = { kind: 'ready'; page: CatalogVariantsPage } | { kind: 'error' };
type PageRegistration = { client: ApiClient; request: PageRequest };
type PageResult = { registration: PageRegistration; state: PageState };
// One authenticated picker visit. A refusal latches here, outside any single search or page.
type AccessVisit = { client: ApiClient };
type ProductResultsProps = {
  workspaceId: string;
  query: string;
  visit: AccessVisit;
  isOpen: (visit: AccessVisit) => boolean;
  onSelect: ManualOrderProductPickerProps['onSelect'];
  onRefused: (visit: AccessVisit) => void;
};

/** Requires both the catalog read permission and permission to create the order before any catalog read. */
function canSelectProducts({
  userId,
  workspaceId,
  permissions,
}: ManualOrderProductPickerProps['workspace']): boolean {
  return (
    userId.trim().length > 0 &&
    workspaceId.trim().length > 0 &&
    permissions.includes('products.read') &&
    permissions.includes('orders.create')
  );
}

/** The API's page size and forward cursor must agree with the page received; reject an unusable page. */
function isBoundedPage(page: CatalogVariantsPage, request: PageRequest): boolean {
  return (
    page.items.length <= PRODUCT_PICKER_PAGE_SIZE &&
    (page.cursor === null ||
      (page.cursor !== request.cursor && page.items.at(-1)?.id === page.cursor))
  );
}

/** A variant row shows the server's actual availability; zero stock is not selectable in this picker. */
function ProductVariantRow({
  variant,
  onSelect,
}: {
  variant: ProductPickerVariant;
  onSelect: ProductResultsProps['onSelect'];
}) {
  const label = variant.label || copy.defaultVariant;
  const selectable = variant.available > 0;
  const availability = `${variant.available} available`;
  const accessibilityLabel = `${variant.productName}, ${label}${variant.sku ? `, SKU ${variant.sku}` : ''}, ${availability}`;
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: !selectable }}
      disabled={!selectable}
      className="min-h-11 gap-1 rounded-sm border border-border bg-card p-3"
      onPress={() => {
        if (selectable) onSelect({ variantId: variant.id, variant });
      }}
      testID={`product-picker-variant-${variant.id}`}
    >
      <Text variant="label">{variant.productName}</Text>
      <Text variant="body" className="text-muted-foreground">
        {label}
      </Text>
      {variant.sku ? (
        <Text variant="body" className="text-muted-foreground">
          SKU {variant.sku}
        </Text>
      ) : null}
      <Text variant="label" className={selectable ? 'text-success' : 'text-muted-foreground'}>
        {availability}
        {selectable ? '' : ` · ${copy.outOfStock}`}
      </Text>
    </Pressable>
  );
}

/** Reads one bounded page at a time. Only the active request/client can populate or expose a page. */
function ProductResults({
  workspaceId,
  query,
  visit,
  isOpen,
  onSelect,
  onRefused,
}: ProductResultsProps) {
  const client = useApiClient();
  const [request, setRequest] = useState<PageRequest>({});
  const [result, setResult] = useState<PageResult | null>(null);
  const registration = useMemo(() => ({ client, request }), [client, request]);
  const state = result?.registration === registration ? result.state : null;

  const currentRegistration = useRef<PageRegistration | null>(null);
  const currentPage = useRef<{
    registration: PageRegistration;
    page: CatalogVariantsPage;
    onSelect: ProductResultsProps['onSelect'];
  } | null>(null);
  const readyPage = state?.kind === 'ready' ? state.page : null;

  // Register the committed request synchronously: an old event handler cannot select from a page
  // that was replaced, refused or unmounted, even if the same query/client/variant later returns.
  useLayoutEffect(() => {
    currentRegistration.current = registration;
    return () => {
      if (currentRegistration.current === registration) currentRegistration.current = null;
    };
  }, [registration]);

  useLayoutEffect(() => {
    if (!readyPage) return;
    const presented = { registration, page: readyPage, onSelect };
    currentPage.current = presented;
    return () => {
      if (currentPage.current === presented) currentPage.current = null;
    };
  }, [registration, readyPage, onSelect]);

  /** Selects only a real, available variant in the currently registered displayed API page. */
  function selectCurrent(selection: Parameters<ProductResultsProps['onSelect']>[0]) {
    const presented = currentPage.current;
    if (
      !isOpen(visit) ||
      currentRegistration.current !== registration ||
      presented?.registration !== registration ||
      presented.page !== readyPage
    )
      return;
    const variant = presented.page.items.find((item) => item.id === selection.variantId);
    if (!variant || variant.available <= 0) return;
    presented.onSelect({ variantId: variant.id, variant });
  }

  /** Invalidate the current row callbacks immediately, before a new page or retry can render. */
  function changePage(next: PageRequest) {
    if (currentRegistration.current !== registration) return;
    currentRegistration.current = null;
    currentPage.current = null;
    setRequest(next);
  }

  useEffect(() => {
    const { client, request } = registration;
    const controller = new AbortController();
    let active = true;
    void listCatalogVariants(
      client,
      workspaceId,
      {
        limit: PRODUCT_PICKER_PAGE_SIZE,
        ...(query ? { q: query } : {}),
        ...(request.cursor ? { cursor: request.cursor } : {}),
      },
      { signal: controller.signal }
    )
      .then((page) => {
        if (!active || currentRegistration.current !== registration) return;
        setResult({
          registration,
          state: isBoundedPage(page, request) ? { kind: 'ready', page } : { kind: 'error' },
        });
      })
      .catch((error: unknown) => {
        // A real refusal from any request of this live visit ends the visit, even when a newer search
        // or page has already replaced this one. A retired visit's refusal is ignored entirely.
        if (isAccessLostError(error)) {
          if (!isOpen(visit)) return;
          currentRegistration.current = null;
          currentPage.current = null;
          onRefused(visit);
          return;
        }
        if (!active || currentRegistration.current !== registration) return;
        setResult({ registration, state: { kind: 'error' } });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [registration, workspaceId, query, visit, isOpen, onRefused]);

  if (!state) {
    return (
      <Box
        accessibilityRole="progressbar"
        accessibilityLabel={copy.loading}
        className="gap-2"
        testID="product-picker-loading"
      >
        <SkeletonRow />
        <SkeletonRow />
      </Box>
    );
  }
  if (state.kind === 'error') {
    return (
      <Box className="gap-2" testID="product-picker-error">
        <Text accessibilityLiveRegion="polite" variant="body" className="text-destructive">
          {copy.failed}
        </Text>
        <Button
          label={copy.retry}
          variant="secondary"
          size="sm"
          onPress={() => changePage({ ...request })}
        />
      </Box>
    );
  }
  const { page } = state;
  return (
    <Box className="gap-2" testID="product-picker-results">
      {page.items.length === 0 ? (
        <Text variant="body" accessibilityLiveRegion="polite" className="text-muted-foreground">
          {copy.empty}
        </Text>
      ) : (
        page.items.map((variant) => (
          <ProductVariantRow key={variant.id} variant={variant} onSelect={selectCurrent} />
        ))
      )}
      <Box className="flex-row flex-wrap gap-2">
        {request.cursor ? (
          <Button label={copy.first} variant="secondary" size="sm" onPress={() => changePage({})} />
        ) : null}
        {page.cursor ? (
          <Button
            label={copy.next}
            variant="secondary"
            size="sm"
            onPress={() => changePage({ cursor: page.cursor! })}
          />
        ) : null}
      </Box>
    </Box>
  );
}

/** Owns one permission-scoped search; text edits hide old results and submit a fresh literal query. */
function ScopedProductPicker({ workspace, onSelect, onAccessLost }: ManualOrderProductPickerProps) {
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [accessLost, setAccessLost] = useState(false);
  const notified = useRef(false);
  const client = useApiClient();
  // A replaced client, scope or unmount retires this visit; its late refusals are ignored.
  const visit = useMemo<AccessVisit>(() => ({ client }), [client]);
  const liveVisit = useRef<AccessVisit | null>(null);
  const refusedVisit = useRef<AccessVisit | null>(null);
  useLayoutEffect(() => {
    liveVisit.current = visit;
    return () => {
      if (liveVisit.current === visit) liveVisit.current = null;
    };
  }, [visit]);
  /** A visit is open until its client, scope or mount is replaced, or a genuine refusal latches it. */
  const isOpen = useCallback(
    (from: AccessVisit) => liveVisit.current === from && refusedVisit.current !== from,
    []
  );
  /** Latches a genuine refusal synchronously so retained row callbacks cannot select afterwards. */
  const refuse = useCallback(
    (from: AccessVisit) => {
      if (!isOpen(from)) return;
      refusedVisit.current = from;
      setAccessLost(true);
    },
    [isOpen]
  );
  const valid = draft.length <= PRODUCT_PICKER_SEARCH_MAX && !draft.includes('\0');
  const changed = draft.trim() !== query;

  useEffect(() => {
    if (accessLost && !notified.current) {
      notified.current = true;
      onAccessLost?.();
    }
  }, [accessLost, onAccessLost]);

  /** Applies only a valid new query; either the keyboard or the explicit button can submit it. */
  function search() {
    if (valid && changed) setQuery(draft.trim());
  }

  if (accessLost) {
    return (
      <Text
        accessibilityLiveRegion="polite"
        variant="body"
        className="text-destructive"
        testID="product-picker-access-lost"
      >
        {copy.accessLost}
      </Text>
    );
  }

  return (
    <Card className="gap-3 p-4" testID="manual-order-product-picker">
      <Text accessibilityRole="header" variant="title">
        {copy.heading}
      </Text>
      <Box className="gap-2">
        <Text variant="label">{copy.searchLabel}</Text>
        <TextInput
          accessibilityLabel={copy.searchLabel}
          placeholder={copy.searchPlaceholder}
          maxLength={PRODUCT_PICKER_SEARCH_MAX}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={search}
          returnKeyType="search"
          invalid={!valid}
          testID="product-picker-search-input"
        />
        <Button label={copy.search} size="sm" disabled={!valid || !changed} onPress={search} />
      </Box>
      {!valid ? (
        <Text accessibilityLiveRegion="polite" variant="body" className="text-destructive">
          {copy.invalidSearch}
        </Text>
      ) : changed ? (
        <Text accessibilityLiveRegion="polite" variant="body" className="text-muted-foreground">
          {copy.searchPending}
        </Text>
      ) : (
        <ProductResults
          key={query}
          workspaceId={workspace.workspaceId}
          query={query}
          visit={visit}
          isOpen={isOpen}
          onSelect={onSelect}
          onRefused={refuse}
        />
      )}
    </Card>
  );
}

/** A reusable manual-order selector. Remounts on user/workspace/permission changes; no cached rows survive a scope change. */
export function ManualOrderProductPicker(props: ManualOrderProductPickerProps) {
  if (!canSelectProducts(props.workspace)) {
    return (
      <Text variant="body" className="text-muted-foreground" testID="product-picker-no-access">
        {copy.denied}
      </Text>
    );
  }
  return <ScopedProductPicker key={buildAccessScopeKey(props.workspace)} {...props} />;
}
