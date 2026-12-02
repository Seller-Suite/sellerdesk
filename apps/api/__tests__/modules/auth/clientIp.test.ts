import { authClientIpHeader, withAuthClientIp } from '../../../src/modules/auth/clientIp';

it('replaces the client-supplied address and preserves the body', async () => {
  const request = new Request('http://localhost/api/auth/sign-in/email', {
    method: 'POST',
    headers: { [authClientIpHeader]: '192.0.2.99' },
    body: '{}',
  });

  const forwarded = withAuthClientIp(request, '192.0.2.10');
  expect(forwarded.headers.get(authClientIpHeader)).toBe('192.0.2.10');
  expect(await forwarded.json()).toEqual({});
});

it('removes the client-supplied address when the runtime does not have one', () => {
  const request = new Request('http://localhost/api/auth/get-session', {
    headers: { [authClientIpHeader]: '192.0.2.99' },
  });

  expect(withAuthClientIp(request, undefined).headers.has(authClientIpHeader)).toBe(false);
});
