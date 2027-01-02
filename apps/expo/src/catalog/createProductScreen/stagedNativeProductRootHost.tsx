import { Platform } from 'react-native';

import type { createStagedProductRootBridge } from '@/operationRecovery/manualProductRecoveryBridge';
import { useSettingsReadConnection } from '@/settings/readAuthority';

import { CreateProductHost } from './createProductHost';

type Props = {
  bridge: ReturnType<typeof createStagedProductRootBridge>;
  openId: string;
  isOpeningCurrent: () => boolean;
  subscribeOpening?: (notify: () => void) => () => void;
};

/** Explicit staged native product host only. The existing routing gate remains hard-off.
 * One committed focus/foreground/root native connection generation protects the actual form and
 * its fresh capability reads. No root recovery bridge or native provider proof means no host;
 * never substitute the ordinary legacy writer or assume online from TanStack's default. */
export function StagedNativeProductRootHost({
  bridge,
  openId,
  isOpeningCurrent,
  subscribeOpening,
}: Props) {
  const { source } = useSettingsReadConnection();
  if (Platform.OS === 'web' || !bridge || !source.nativeSupported) return null;
  return (
    <CreateProductHost
      owner={bridge.owner}
      openId={openId}
      isOpeningCurrent={isOpeningCurrent}
      subscribeOpening={subscribeOpening}
      connectionSource={source}
      allowRecoveryOnly
      refreshFresh={bridge.refreshFresh}
      isNewWriteAvailable={bridge.isNewWriteAvailable}
    />
  );
}
