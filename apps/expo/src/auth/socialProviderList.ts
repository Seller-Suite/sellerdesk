import { toApiError } from '@repo/api-client';
import { socialProviders, type SocialProvider } from '@repo/contracts';

/** Type guard that accepts only provider names this app can sign in with. */
export function isSocialProvider(value: unknown): value is SocialProvider {
  return socialProviders.some((provider) => provider === value);
}

/** Reads the provider list from a response body, keeping only known providers; a malformed body yields none. */
export function parseSocialProviderList(body: unknown): SocialProvider[] {
  if (typeof body !== 'object' || body === null || !('providers' in body)) return [];
  if (!Array.isArray(body.providers)) return [];

  return body.providers.filter(isSocialProvider);
}

/** The response fields this module reads; the typed API client's responses satisfy it. */
export type SocialProviderListResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

/** The provider endpoint of the typed API client, reduced to the call this module makes. */
export type SocialProviderListEndpoint = { $get(): Promise<SocialProviderListResponse> };

/** Fetches the configured social providers; a failed response throws the API error so the query reports it. */
export async function fetchSocialProviderList(
  endpoint: SocialProviderListEndpoint
): Promise<SocialProvider[]> {
  const response = await endpoint.$get();
  if (!response.ok) throw await toApiError(response);

  return parseSocialProviderList(await response.json());
}
