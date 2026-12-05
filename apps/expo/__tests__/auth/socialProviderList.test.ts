import { ApiError } from '@repo/api-client';

import {
  fetchSocialProviderList,
  isSocialProvider,
  parseSocialProviderList,
  type SocialProviderListEndpoint,
} from '@/auth/socialProviderList';

// Builds a JSON response with the given status, as the provider endpoint would return it.
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('social provider list', () => {
  it('recognises the providers the contracts define', () => {
    expect(isSocialProvider('google')).toBe(true);
    expect(isSocialProvider('facebook')).toBe(true);
    expect(isSocialProvider('github')).toBe(false);
  });

  it('keeps only known providers from the list', () => {
    expect(parseSocialProviderList({ providers: ['facebook', 'github', 'google'] })).toEqual([
      'facebook',
      'google',
    ]);
  });

  it.each([
    ['a missing providers field', {}],
    ['a providers value that is not a list', { providers: 'google' }],
    ['a body that is not an object', 'google'],
    ['no body', undefined],
  ])('yields no providers for %s', (_label, body) => {
    expect(parseSocialProviderList(body)).toEqual([]);
  });

  it('returns the configured providers from a successful response', async () => {
    const endpoint: SocialProviderListEndpoint = {
      $get: async () => jsonResponse({ providers: ['google'] }),
    };

    await expect(fetchSocialProviderList(endpoint)).resolves.toEqual(['google']);
  });

  it('throws the API error with the server code when the request fails', async () => {
    const endpoint: SocialProviderListEndpoint = {
      $get: async () => jsonResponse({ error: { code: 'INTERNAL', message: 'Unavailable' } }, 500),
    };

    const error = await fetchSocialProviderList(endpoint).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 500, code: 'INTERNAL', message: 'Unavailable' });
  });

  it('throws a generic API error when the failed response has no error body', async () => {
    const endpoint: SocialProviderListEndpoint = {
      $get: async () => new Response('gateway down', { status: 502 }),
    };

    await expect(fetchSocialProviderList(endpoint)).rejects.toMatchObject({
      status: 502,
      code: 'unknown_error',
      message: 'Request failed',
    });
  });
});
