import { AUTH_ERROR_CODES, type SocialProvider } from '@repo/contracts';
import { useLayoutEffect, useRef, useState } from 'react';

import type { SocialSignInProps } from '../types';
import { describeAuthError, describeProviderUnavailable } from '../utils';

/** Social sign-in state: which provider is pending, the last failure message, and the starter for a provider. */
export type SocialSignInState = {
  pendingProvider: SocialProvider | undefined;
  error: string | undefined;
  signInWith: (provider: SocialProvider, isCurrent?: () => boolean) => Promise<void>;
};

/** Tracks one social provider request at a time; a provider the API does not report is explained without a request. */
export function useSocialSignIn(
  configuredProviders: SocialSignInProps['providers'],
  onSocialSignIn: SocialSignInProps['onSocialSignIn']
): SocialSignInState {
  const [pendingProvider, setPendingProvider] = useState<SocialProvider>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const currentRevision = useRef(0);

  const mounted = useRef(false);
  const inFlight = useRef(false);
  const configuration = configuredProviders.join('|');
  const [binding, setBinding] = useState({ configuration, generation: 0 });
  const generation =
    binding.configuration === configuration ? binding.generation : binding.generation + 1;
  if (binding.configuration !== configuration) setBinding({ configuration, generation });
  const latest = useRef({ generation, onSocialSignIn });
  useLayoutEffect(() => {
    latest.current = { generation, onSocialSignIn };
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Only a current configured provider may start; a retained press cannot overlap a pending attempt. */
  async function signInWith(provider: SocialProvider, isCurrent = () => true) {
    if (
      !mounted.current ||
      !isCurrent() ||
      inFlight.current ||
      revision !== currentRevision.current ||
      latest.current.generation !== generation ||
      latest.current.onSocialSignIn !== onSocialSignIn
    )
      return;
    const action = onSocialSignIn;
    if (!configuredProviders.includes(provider)) {
      setError(describeProviderUnavailable(provider));
      return;
    }
    inFlight.current = true;
    currentRevision.current += 1;
    const requestRevision = currentRevision.current;
    setRevision(requestRevision);
    setError(undefined);
    setPendingProvider(provider);
    try {
      if (
        !mounted.current ||
        !isCurrent() ||
        latest.current.generation !== generation ||
        latest.current.onSocialSignIn !== action ||
        currentRevision.current !== requestRevision
      )
        return;
      const result = await action(provider);
      if (
        mounted.current &&
        isCurrent() &&
        latest.current.generation === generation &&
        latest.current.onSocialSignIn === action &&
        !result.ok
      )
        setError(describeAuthError(result.error));
    } catch {
      if (
        mounted.current &&
        isCurrent() &&
        latest.current.generation === generation &&
        latest.current.onSocialSignIn === action
      )
        setError(describeAuthError({ code: AUTH_ERROR_CODES.NETWORK_ERROR, message: '' }));
    } finally {
      inFlight.current = false;
      if (mounted.current) {
        currentRevision.current += 1;
        setRevision(currentRevision.current);
        setPendingProvider(undefined);
      }
    }
  }

  return { pendingProvider, error, signInWith };
}
