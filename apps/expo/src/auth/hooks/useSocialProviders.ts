import { useApiClient } from '@repo/api-client';
import type { SocialProvider } from '@repo/contracts';
import { useQuery } from '@tanstack/react-query';

import { AUTH_QUERY_KEYS, UNVERIFIED_SOCIAL_PROVIDERS } from '../constants';
import { fetchSocialProviderList } from '../socialProviderList';

/** Returns the social providers the API has configured; every supported provider is assumed while loading or on failure. */
export function useSocialProviders(): readonly SocialProvider[] {
  const apiClient = useApiClient();
  const { data } = useQuery({
    queryKey: AUTH_QUERY_KEYS.socialProviders,
    queryFn: () => fetchSocialProviderList(apiClient.api.auth.providers),
  });

  return data ?? UNVERIFIED_SOCIAL_PROVIDERS;
}
