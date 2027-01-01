import { useLayoutEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';

import { authClient } from '@/lib/authClient';

import { createAuthActionOwner } from '../authActions';
import { useRootSessionDispatch } from '../rootSessionDispatch';
import type { AuthActions, SocialCallbackUrls } from '../types';
import { resolveSocialCallbackUrls } from '../utils';

// Reads the callbacks at sign-in time, since the web origin is only known in the browser.
function readSocialCallbacks(): SocialCallbackUrls {
  const webOrigin = Platform.OS === 'web' ? window.location.origin : undefined;
  return resolveSocialCallbackUrls(Platform.OS, webOrigin);
}

/** Returns the auth actions bound to the app's Better Auth client, created once per mounted component. */
export function useAuthActions(): AuthActions {
  const root = useRootSessionDispatch();
  const proof = root?.proof;
  const isRootCurrent = root?.isCurrent;
  const [owner] = useState(() => {
    let mounted = false;
    return {
      actions: createAuthActionOwner({
        client: authClient,
        resolveSocialCallbacks: readSocialCallbacks,
        isCurrent: () => mounted,
      }),
      activate() {
        mounted = true;
      },
      retire() {
        mounted = false;
      },
    };
  });
  useLayoutEffect(() => {
    owner.activate();
    return owner.retire;
  }, [owner]);
  // Retained controls bind to the proof which rendered them; a newly settled guest opening
  // can offer new controls but shares the existing in-flight SDK action.
  return useMemo(
    () =>
      owner.actions.bind(
        () => proof?.authority.kind === 'signed-out' && isRootCurrent?.(proof) === true
      ),
    [owner, proof, isRootCurrent]
  );
}
