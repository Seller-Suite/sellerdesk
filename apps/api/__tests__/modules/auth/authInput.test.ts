import { createAuthInputHandler } from '../../../src/modules/auth/authInput';

const webOrigin = 'https://app.example.com';

function setup(mailEnabled = true) {
  const handler = jest.fn(async (request: Request) => Response.json(await request.json()));
  const send = createAuthInputHandler(handler, { webOrigin, mailEnabled });
  return {
    handler,
    post: (path: string, body: object) =>
      send(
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

it('declines email signup while mail is unconfigured', async () => {
  const { post, handler } = setup(false);
  expect((await post('/sign-up/email', {})).status).toBe(503);
  expect(handler).not.toHaveBeenCalled();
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
