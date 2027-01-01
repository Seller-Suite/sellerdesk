import { useApiClient } from '@repo/api-client';
import { orderCurrencySchema } from '@repo/contracts';
import { Button } from '@repo/ui';
import { useFocusEffect } from 'expo-router';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { View } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { createSettingsLandingConnection } from '@/settings/settingsLanding/settingsLandingHost';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { CatalogScreen } from '../catalogScreen';
import { CreateProductHost } from '../createProductScreen/createProductHost';
import { ADD_PRODUCT_LABELS, ADD_PRODUCT_MOUNT_ENABLED } from './constants';
import type { AddProductOwner } from './types';
import { getAddProductOwner, nextAddProductOpenId } from './utils';

type OpenVisit = {
  openId: string;
  isCurrent: () => boolean;
  subscribe: (notify: () => void) => () => void;
  retire: () => void;
};
const unavailable = () => null;
const noSubscription = () => () => undefined;

/** The actual Products route is read-only until durable create recovery is verified. */
export function ProductsWithAddProduct(props: { owner?: AddProductOwner }) {
  if (!ADD_PRODUCT_MOUNT_ENABLED) {
    return (
      <View className="min-h-0 flex-1">
        <CatalogScreen />
      </View>
    );
  }
  return <EnabledAddProductRoute {...props} />;
}

function EnabledAddProductRoute({ owner = getAddProductOwner() }: { owner?: AddProductOwner }) {
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const session = authClient.useSession();
  const userId = session.data?.user?.id;
  const sessionId = session.data?.session?.id;
  const client = useApiClient();
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const [source] = useState(createSettingsLandingConnection);
  const focus = useSyncExternalStore(source.connection.subscribe, source.getFocus, unavailable);
  useFocusEffect(
    useCallback(() => {
      source.setFocused(true);
      return () => source.setFocused(false);
    }, [source])
  );
  const authority = rootProof?.authority;
  const renderedRoot = Boolean(
    rootProof?.access?.canUseWorkspace &&
    authority?.kind === 'signed-in' &&
    authority.sessionId === sessionId &&
    authority.userId === userId &&
    session.data?.session?.userId === userId &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error
  );
  const rootReady = renderedRoot && root?.isCurrent(rootProof) === true;
  const [, recheckRoot] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    let mounted = true;
    if (renderedRoot && !rootReady) {
      queueMicrotask(() => {
        if (mounted && root?.isCurrent(rootProof) === true) recheckRoot();
      });
    }
    return () => {
      mounted = false;
    };
  }, [renderedRoot, rootReady, root, rootProof]);
  const connection = useMemo(
    () => ({
      subscribe: source.connection.subscribe,
      getSnapshot: () =>
        root?.isCurrent(rootProof) === true ? source.connection.getSnapshot() : null,
    }),
    [source, root, rootProof]
  );
  const generation = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    unavailable
  );
  const fingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const isAuthorityCurrent = () =>
    Boolean(
      rootReady &&
      root?.isCurrent(rootProof) === true &&
      focus !== null &&
      source.getFocus() === focus &&
      generation !== null &&
      connection.getSnapshot() === generation &&
      isSelectionReady &&
      receipt &&
      selectionProof?.getSnapshot() === receipt &&
      receipt.workspaceId === selectedWorkspace?.id &&
      receipt.permissionFingerprint === fingerprint &&
      receipt.authority?.userId === userId &&
      receipt.authority?.sessionId === sessionId &&
      receipt.authority?.client === client &&
      selectedWorkspace?.permissions.includes('products.write') &&
      'isSupported' in owner
    );

  const [visit, setVisit] = useState<OpenVisit | null>(null);
  const [epoch, setEpoch] = useState(0);
  const visitCurrent = Boolean(visit?.isCurrent() && isAuthorityCurrent());
  if (visit && !visitCurrent) {
    setVisit(null);
    setEpoch((value) => value + 1);
  }
  const read = useWorkspaceWriteCapabilities({
    enabled: !visit && isAuthorityCurrent(),
    visitId: epoch,
    connection,
  });
  const renderToken = {};
  const registration = useRef<object | null>(null);
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      if (registration.current === renderToken) registration.current = null;
    };
  });
  const capability = read.capability;
  const canAdd = Boolean(
    isAuthorityCurrent() &&
    capability?.canCreateProduct &&
    capability.workspaceId === selectedWorkspace?.id &&
    orderCurrencySchema.safeParse(capability.currency).success
  );

  // A retained button never opens a form after a retired focus, connection, selection or root.
  function openForm() {
    if (
      visit ||
      registration.current !== renderToken ||
      !canAdd ||
      !isAuthorityCurrent() ||
      !read.isCurrent(capability)
    )
      return;
    registration.current = null;
    let active = true;
    const listeners = new Set<() => void>();
    setVisit({
      openId: nextAddProductOpenId(),
      isCurrent: () => active && isAuthorityCurrent(),
      subscribe: (notify) => {
        listeners.add(notify);
        return () => {
          listeners.delete(notify);
        };
      },
      retire: () => {
        if (!active) return;
        active = false;
        for (const notify of [...listeners]) notify();
      },
    });
  }

  function closeForm() {
    if (!visitCurrent || registration.current !== renderToken || !visit?.isCurrent()) return;
    registration.current = null;
    visit.retire();
    setVisit(null);
    setEpoch((value) => value + 1);
  }

  if (visit && visitCurrent)
    return (
      <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
        <Button label={ADD_PRODUCT_LABELS.back} variant="secondary" onPress={closeForm} />
        <View className="min-h-0 flex-1">
          <CreateProductHost
            owner={owner}
            openId={visit.openId}
            isOpeningCurrent={visit.isCurrent}
            subscribeOpening={visit.subscribe}
          />
        </View>
      </View>
    );
  return (
    <View className="min-h-0 flex-1">
      {canAdd ? (
        <View className="flex-row justify-end bg-background px-4 pt-4 lg:px-6">
          <Button label={ADD_PRODUCT_LABELS.open} onPress={openForm} />
        </View>
      ) : null}
      <CatalogScreen />
    </View>
  );
}
