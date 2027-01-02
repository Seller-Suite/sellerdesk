import { useApiClient } from '@repo/api-client';
import { useLayoutEffect, useMemo, useRef } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { captureRootRecoveryOpening } from './rootRecoveryOpening';

type Input = Omit<
  Parameters<typeof captureRootRecoveryOpening>[0],
  'root' | 'selection' | 'client'
>;

/** Staged feature integration seam. Captures the real committed providers at an action boundary,
 * not during render; an unmounted or replaced capture callback loses authority synchronously. */
export function useRootRecoveryCapture() {
  const root = useRootSessionDispatch();
  const client = useApiClient();
  const { selectionProof } = useWorkspaceContext();
  const lease = useRef<{ registration: object } | null>(null);
  const registration = useMemo(() => {
    const token = {};
    return {
      token,
      capture(input: Input) {
        const activation = lease.current;
        if (!activation || activation.registration !== token || !root || !selectionProof)
          return null;
        return captureRootRecoveryOpening({
          ...input,
          root,
          client,
          selection: selectionProof,
          isOpeningCurrent: () => lease.current === activation && input.isOpeningCurrent(),
        });
      },
    };
  }, [root, client, selectionProof]);
  useLayoutEffect(() => {
    const activation = { registration: registration.token };
    lease.current = activation;
    return () => {
      if (lease.current === activation) lease.current = null;
    };
  }, [registration]);
  return registration.capture;
}
