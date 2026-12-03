import { createAuthDispatcher } from '../../../src/modules/auth/authDispatcher';

const webOrigin = 'https://app.example.com';

/** Captures the request received by the auth handler after validation. */
function setup(mailEnabled = true) {
  const handler = jest.fn(async (request: Request) => Response.json(await request.json()));
  const dispatchAuthRequest = createAuthDispatcher(handler, { webOrigin, mailEnabled });
  return {
    handler,
    post: (path: string, body: object) =>
      dispatchAuthRequest(
        new Request(`https://api.example.com/api/auth${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      ),
  };
}

it('forwards only normalized signup input with a server-owned callback', async () => {
  const { post } = setup();
  const response = await post('/sign-up/email', {
    name: ' Asha ',
    email: 'Asha@Example.com',
    password: 'Abcdef1!',
    role: 'admin',
    emailVerified: true,
    username: 'other-user',
    createdAt: '2026-01-01',
    image: 'https://other.example/avatar',
    callbackURL: 'https://other.example',
  });
  expect(await response.json()).toEqual({
    name: 'Asha',
    email: 'asha@example.com',
    password: 'Abcdef1!',
    callbackURL: `${webOrigin}/auth?verified=1`,
  });
});

it('uses the web origin for password reset redirects', async () => {
  const { post } = setup();
  expect(
    await (
      await post('/request-password-reset', {
        email: 'Asha@Example.com',
        redirectTo: 'https://other.example',
      })
    ).json()
  ).toEqual({ email: 'asha@example.com', redirectTo: `${webOrigin}/reset-password` });
});

it('discards user-supplied role and username on profile updates', async () => {
  const { post } = setup();
  expect(
    await (await post('/update-user', { name: 'Asha', role: 'admin', username: 'other' })).json()
  ).toEqual({ name: 'Asha' });
});

it('rejects an invalid new password before handing it to Better Auth', async () => {
  const { post, handler } = setup();
  expect(
    (await post('/reset-password', { token: 'example', newPassword: 'abcdefgh' })).status
  ).toBe(400);
  expect(handler).not.toHaveBeenCalled();
});

it.each(['/sign-up/email', '/send-verification-email', '/request-password-reset'])(
  'does not call the auth handler for %s when mail is unconfigured',
  async (path) => {
    const { post, handler } = setup(false);
    expect((await post(path, {})).status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  }
);

it('still forwards password reset completion when mail is unconfigured', async () => {
  const { post, handler } = setup(false);
  expect(
    (await post('/reset-password', { token: 'example', newPassword: 'Abcdef1!' })).status
  ).toBe(200);
  expect(handler).toHaveBeenCalledTimes(1);
});

it('forwards only provider and callback fields for redirect-based social sign-in', async () => {
  const { post } = setup();
  const response = await post('/sign-in/social', {
    provider: 'google',
    callbackURL: '/',
    idToken: { token: 'untrusted' },
    scopes: ['unexpected-scope'],
  });
  expect(await response.json()).toEqual({ provider: 'google', callbackURL: '/' });
});

it.each([
  ['/sign-in/email', { email: 'Asha@Example.com', password: 'Abcdef1!' }],
  ['/sign-in/username', { username: 'asha', password: 'Abcdef1!' }],
  ['/change-password', { currentPassword: 'Abcdef1!', newPassword: 'ExamplePass1!' }],
  ['/send-verification-email', { email: 'Asha@Example.com' }],
])('validates and handles %s', async (path, body) => {
  const { handler, post } = setup();
  expect((await post(path, body)).status).toBe(200);
  expect(handler).toHaveBeenCalledTimes(1);
});

it('rejects malformed JSON before calling the auth handler', async () => {
  const { handler } = setup();
  const dispatch = createAuthDispatcher(handler, { webOrigin, mailEnabled: true });
  const response = await dispatch(
    new Request('https://api.example.com/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    })
  );
  expect(response.status).toBe(400);
  expect(handler).not.toHaveBeenCalled();
});
