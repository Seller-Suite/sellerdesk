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
import { ADD_PRODUCT_LABELS, ADD_PRODUCT_MOUNT_ENABLED } from './constants';
import type { AddProductOwner } from './types';
import { getAddProductOwner, nextAddProductOpenId } from './utils';

type OpenVisit = { scope: string; openId: string };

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

/**
 * Staged creation flow: the entry additionally needs the server's default-off current capability.
 * The catalog is unmounted while a form is open, so closing always refetches it.
 */
function EnabledAddProductRoute({ owner = getAddProductOwner() }: { owner?: AddProductOwner }) {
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
