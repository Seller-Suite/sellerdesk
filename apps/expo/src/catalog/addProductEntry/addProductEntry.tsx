import { orderCurrencySchema } from '@repo/contracts';
import { Button } from '@repo/ui';
import { useState } from 'react';
import { View } from 'react-native';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { CatalogScreen } from '../catalogScreen';
import { useCatalogClientId } from '../hooks';
import { CreateProductHost } from '../createProductScreen/createProductHost';
import { ADD_PRODUCT_LABELS } from './constants';
import type { AddProductOwner } from './types';
import { getAddProductOwner, nextAddProductOpenId } from './utils';

type OpenVisit = { scope: string; openId: string };

/**
 * Products route: the read-only catalog, plus an Add Product entry only while the server reports the
 * default-off create capability for this member, workspace and currency. The catalog is unmounted
 * while a form is open, so closing always refetches it.
 */
export function ProductsWithAddProduct({
  owner = getAddProductOwner(),
}: {
  owner?: AddProductOwner;
}) {
  const { selectedWorkspace } = useWorkspaceContext();
  const session = authClient.useSession();
  const clientId = useCatalogClientId();
  const [visit, setVisit] = useState<OpenVisit | null>(null);
  const [epoch, setEpoch] = useState(0);
  const scope = JSON.stringify([
    session.data?.session?.id,
    session.data?.user.id,
    selectedWorkspace?.id,
    [...(selectedWorkspace?.permissions ?? [])].sort(),
    clientId,
  ]);
  // A session, workspace, permission or transport change retires the open form for good.
  if (visit && visit.scope !== scope) setVisit(null);
  const openId = visit?.scope === scope ? visit.openId : null;

  // Close the form and make the next catalog mount and capability read fresh.
  function closeForm() {
    setVisit(null);
    setEpoch((value) => value + 1);
  }

  if (openId)
    return (
      <View className="min-h-0 flex-1 bg-background px-4 pt-4 lg:px-6">
        <Button label={ADD_PRODUCT_LABELS.back} variant="secondary" onPress={closeForm} />
        <View className="min-h-0 flex-1">
          <CreateProductHost owner={owner} openId={openId} />
        </View>
      </View>
    );
  return (
    <View className="min-h-0 flex-1">
      {selectedWorkspace?.permissions.includes('products.write') ? (
        <AddProductEntry
          key={epoch}
          workspaceId={selectedWorkspace.id}
          epoch={epoch}
          onOpen={() => setVisit({ scope, openId: nextAddProductOpenId() })}
        />
      ) : null}
      <CatalogScreen />
    </View>
  );
}

/** Shown only for a write-permitted member; reads no data for read-only members. */
function AddProductEntry({
  workspaceId,
  epoch,
  onOpen,
}: {
  workspaceId: string;
  epoch: number;
  onOpen: () => void;
}) {
  const read = useWorkspaceWriteCapabilities({ enabled: true, visitId: epoch });
  const capability = read.capability;
  const canAdd = Boolean(
    capability?.canCreateProduct &&
    capability.workspaceId === workspaceId &&
    orderCurrencySchema.safeParse(capability.currency).success
  );
  if (!canAdd) return null;

  // Open one fresh form only from a capability proof that is still the live read.
  function openForm() {
    if (read.isCurrent(capability)) onOpen();
  }

  return (
    <View className="flex-row justify-end bg-background px-4 pt-4 lg:px-6">
      <Button label={ADD_PRODUCT_LABELS.open} onPress={openForm} />
    </View>
  );
}
