import type { SocialProvider } from '@repo/contracts';
import { useCallback, useState } from 'react';

import type { SocialSignInProps } from '../types';
import { describeAuthError, describeProviderUnavailable } from '../utils';

/** Social sign-in state: which provider is pending, the last failure message, and the starter for a provider. */
export type SocialSignInState = {
  pendingProvider: SocialProvider | undefined;
  error: string | undefined;
  signInWith: (provider: SocialProvider) => Promise<void>;
};

/** Tracks one social provider request at a time; a provider the API does not report is explained without a request. */
export function useSocialSignIn(
  configuredProviders: SocialSignInProps['providers'],
  onSocialSignIn: SocialSignInProps['onSocialSignIn']
): SocialSignInState {
  const [pendingProvider, setPendingProvider] = useState<SocialProvider>();
  const [error, setError] = useState<string>();

  // Runs the provider request when it is configured, clears the pending marker afterwards, and stores the message when it fails.
  const signInWith = useCallback(
    async (provider: SocialProvider) => {
      setError(undefined);
      if (!configuredProviders.includes(provider)) {
        setError(describeProviderUnavailable(provider));
        return;
      }
      setPendingProvider(provider);
      try {
        const result = await onSocialSignIn(provider);
        if (!result.ok) setError(describeAuthError(result.error));
      } finally {
        setPendingProvider(undefined);
      }
    },
    [configuredProviders, onSocialSignIn]
  );

  return { pendingProvider, error, signInWith };
}
