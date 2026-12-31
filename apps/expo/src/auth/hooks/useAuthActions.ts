import { useLayoutEffect, useState } from 'react';
import { Platform } from 'react-native';

import { authClient } from '@/lib/authClient';

import { createAuthActions } from '../authActions';
import type { AuthActions, SocialCallbackUrls } from '../types';
import { resolveSocialCallbackUrls } from '../utils';

// Reads the callbacks at sign-in time, since the web origin is only known in the browser.
function readSocialCallbacks(): SocialCallbackUrls {
  const webOrigin = Platform.OS === 'web' ? window.location.origin : undefined;
  return resolveSocialCallbackUrls(Platform.OS, webOrigin);
}

/** Returns the auth actions bound to the app's Better Auth client, created once per mounted component. */
export function useAuthActions(): AuthActions {
  const [owner] = useState(() => {
    let mounted = false;
    return {
      actions: createAuthActions({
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
  return owner.actions;
}
