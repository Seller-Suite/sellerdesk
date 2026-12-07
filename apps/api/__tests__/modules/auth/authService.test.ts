import { createHash } from 'node:crypto';

import { memoryAdapter } from 'better-auth/adapters/memory';

import { createAuthDispatcher } from '../../../src/modules/auth/authDispatcher';
import { AUTH_CLIENT_IP_HEADER } from '../../../src/modules/auth/constants';
import { resolveSocialProviders } from '../../../src/modules/auth/utils';
import { createAuthService } from '../../../src/modules/auth/authService';
import { createOtpGuards } from '../../../src/modules/auth/otp/guards';
import { createOtpHasher } from '../../../src/modules/auth/otp/utils';
import type { AuthHandler, AuthMailer } from '../../../src/modules/auth/types';
import { createMemoryRateLimiter } from '../../utils/memoryRateLimiter';

// Better Auth runs for real here, on an in-memory adapter. The database package is replaced so its Postgres client never loads.
jest.mock('@repo/database', () => ({
  users: {},
  sessions: {},
  accounts: {},
  verifications: {},
}));

const BASE_URL = 'http://localhost:3001';
const SECRET = 'test-secret-with-at-least-32-characters';
const EMAIL = 'asha@example.com';
const VERIFICATION_IDENTIFIER = `email-verification-otp-${EMAIL}`;
const TIMEOUT_MARKER = 'timed out';

type Row = Record<string, unknown>;
type SentMail = { kind: string; recipient: { id: string; email: string }; code: string };

/** Builds the real auth instance on an in-memory adapter, captures mail, and puts the dispatcher in front of it. */
function createHarness(provisionBillingAccount?: (userId: string) => Promise<void>) {
  const tables: Record<'user' | 'session' | 'account' | 'verification', Row[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const sent: SentMail[] = [];
  let nowMs = Date.now();
  let mailGate: Promise<void> | null = null;
  let mailFails = false;

  const sendMail: AuthMailer = async (kind, recipient, code) => {
    if (mailGate) await mailGate;
    if (mailFails) throw new Error(`Provider refused ${recipient.email} with code ${code}.`);
    sent.push({ kind, recipient, code });
  };

  const rateLimiter = createMemoryRateLimiter(() => nowMs);
  const auth = createAuthService(memoryAdapter(tables), {
    baseURL: BASE_URL,
    secret: SECRET,
    trustedOrigins: [BASE_URL],
    rateLimiter,
    sendMail,
    provisionBillingAccount,
    socialProviders: resolveSocialProviders({
      BETTER_AUTH_URL: BASE_URL,
      BETTER_AUTH_SECRET: SECRET,
      APP_SCHEME: 'sellerdesk',
      NOVU_VERIFICATION_WORKFLOW: 'verification',
      FACEBOOK_CLIENT_ID: 'facebook-app',
      FACEBOOK_CLIENT_SECRET: 'facebook-secret',
    }).configuration,
  });
  const findEmailAccount = async (email: string) => {
    const row = tables.user.find((user) => user.email === email);
    return row ? { emailVerified: row.emailVerified === true } : null;
  };
  const dispatch = createAuthDispatcher(auth.handler, {
    mailEnabled: true,
    otpGuards: createOtpGuards(rateLimiter),
    findEmailAccount,
  });

  return {
    auth,
    tables,
    sent,
    dispatch,
    /** Moves the clock past the resend cooldown or the hourly cap, leaving Better Auth's own clock alone. */
    advanceSeconds: (seconds: number) => {
      nowMs += seconds * 1000;
    },
    /** Makes every later mail send wait; the returned function releases them. */
    holdMail: () => {
      let release = () => {};
      mailGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        mailGate = null;
        release();
      };
    },
    setMailFailure: (fails: boolean) => {
      mailFails = fails;
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

/** Posts JSON through a handler with a fresh client address, so Better Auth's per-address limits never interfere. */
function postJson(handler: AuthHandler, path: string, body: object, cookie?: string) {
  return handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cookie && { Cookie: cookie, Origin: BASE_URL }),
        [AUTH_CLIENT_IP_HEADER]: crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    })
  );
}

/** Waits for background mail work to settle, checking the condition after each short pause. */
async function waitFor(condition: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Background work did not finish in time.');
}

/** Seeds a legacy unverified email account and retrieves its verification code. */
async function sendLegacyVerification(harness: Harness) {
  const user = await harness.auth.$context.then(({ internalAdapter }) =>
    internalAdapter.createUser(
      { email: EMAIL, name: 'Asha Rao', emailVerified: false },
      { method: 'email-otp' }
    )
  );
  expect(user).toBeTruthy();
  const response = await postJson(harness.dispatch, '/email-otp/send-verification-otp', {
    email: EMAIL,
  });
  expect(response.status).toBe(200);
  await waitFor(() => harness.sent.length === 1);
  return harness.sent[0]?.code ?? '';
}

/** Creates a browser session through the real OAuth callback with mocked Facebook endpoints. */
async function signInWithFacebook(harness: Harness) {
  const provider = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'graph.facebook.com') throw new Error('Unexpected fetch during OAuth');
    if (url.pathname.endsWith('/oauth/access_token')) {
      return Response.json({ access_token: 'facebook-access-token', token_type: 'bearer' });
    }
    if (url.pathname === '/debug_token') {
      return Response.json({
        data: { is_valid: true, app_id: 'facebook-app', user_id: 'seller-1' },
      });
    }
    if (url.pathname === '/me') {
      return Response.json({
        id: 'seller-1',
        name: 'Asha Rao',
        email: EMAIL,
        picture: { data: { url: 'https://example.com/avatar' } },
      });
    }
    throw new Error('Unexpected Facebook endpoint');
  });

  try {
    const start = await postJson(harness.dispatch, '/sign-in/social', {
      provider: 'facebook',
      callbackURL: BASE_URL,
    });
    expect(start.status).toBe(200);
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get('state') ?? '';
    const stateCookie = start.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ');
    const callback = new URL(`${BASE_URL}/api/auth/callback/facebook`);
    callback.search = new URLSearchParams({ code: 'facebook-code', state }).toString();
    return await harness.dispatch(new Request(callback, { headers: { Cookie: stateCookie } }));
  } finally {
    provider.mockRestore();
  }
}

/** Extracts cookies for subsequent requests from the test browser. */
function sessionCookies(response: Response) {
  return response.headers
    .getSetCookie()
    .filter((cookie) => cookie.startsWith('better-auth.session_'))
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

describe('Facebook sign-in and account email', () => {
  it('signs in without email verification or a verification email', async () => {
    const harness = createHarness();
    const signIn = await signInWithFacebook(harness);
    expect(signIn.headers.get('location')).toBe(BASE_URL);
    expect(sessionCookies(signIn)).toContain('better-auth.session_token');
    expect(harness.tables.user[0]).toMatchObject({ email: EMAIL, emailVerified: false });
    expect(
      harness.tables.verification.filter((row) => row.identifier === VERIFICATION_IDENTIFIER)
    ).toHaveLength(0);
    expect(harness.sent).toHaveLength(0);
  });

  it('keeps an existing email account separate from an unverified Facebook identity', async () => {
    const harness = createHarness();
    const code = await sendLegacyVerification(harness);
    await postJson(harness.auth.handler, '/email-otp/verify-email', { email: EMAIL, otp: code });
    const signIn = await signInWithFacebook(harness);

    expect(signIn.headers.get('location')).toContain('error=account_not_linked');
    expect(sessionCookies(signIn)).toBe('');
    expect(harness.tables.account.map((account) => account.providerId)).toEqual([]);
  });

  it('needs the Facebook session to verify its current address and blocks mailbox-only sign-in', async () => {
    const harness = createHarness();
    const cookie = sessionCookies(await signInWithFacebook(harness));
    const sendSignIn = await postJson(harness.dispatch, '/email-otp/send-verification-otp', {
      email: EMAIL,
      type: 'sign-in',
    });
    expect(sendSignIn.status).toBe(200);
    expect(
      harness.tables.verification.some((row) => String(row.identifier).includes('sign-in-otp'))
    ).toBe(false);
    await postJson(harness.dispatch, '/email-otp/send-verification-otp', { email: EMAIL }, cookie);
    await waitFor(() => harness.sent.length === 1);
    const input = { email: EMAIL, code: harness.sent[0]?.code };

    const signInCode = await harness.auth.api.createVerificationOTP({
      body: { email: EMAIL, type: 'sign-in' },
    });
    const signIn = await postJson(harness.dispatch, '/sign-in/email-otp', {
      email: EMAIL,
      code: signInCode,
    });
    expect(signIn.status).toBe(400);
    expect(sessionCookies(signIn)).toBe('');
    expect(harness.tables.account[0]?.providerId).toBe('facebook');

    const guest = await postJson(harness.dispatch, '/email-otp/verify-email', input);
    expect(guest.status).toBe(400);
    expect(harness.tables.user[0]?.emailVerified).toBe(false);

    const verified = await postJson(harness.dispatch, '/email-otp/verify-email', input, cookie);
    expect(verified.status).toBe(200);
    expect(harness.tables.user[0]?.emailVerified).toBe(true);
  });

  it('changes an unverified email only after its code succeeds and retains Facebook sign-in', async () => {
    const harness = createHarness();
    const cookie = sessionCookies(await signInWithFacebook(harness));
    const email = 'new-address@example.com';
    const unauthenticatedSend = await postJson(
      harness.dispatch,
      '/email-otp/request-email-change',
      {
        email,
      }
    );
    expect(unauthenticatedSend.status).toBe(401);
    const requested = await postJson(
      harness.dispatch,
      '/email-otp/request-email-change',
      { email },
      cookie
    );
    expect(requested.status).toBe(200);
    const resend = await postJson(
      harness.dispatch,
      '/email-otp/request-email-change',
      { email },
      cookie
    );
    expect(resend.status).toBe(429);
    expect(await resend.json()).toMatchObject({
      error: { code: 'resend_too_soon', retryAfterSeconds: 30 },
    });
    await waitFor(() => harness.sent.length === 1);
    expect(harness.sent[0]).toMatchObject({ recipient: { email } });
    expect(harness.tables.user[0]).toMatchObject({ email: EMAIL, emailVerified: false });

    const input = { email, code: harness.sent[0]?.code };
    const guest = await postJson(harness.dispatch, '/email-otp/change-email', input);
    expect(guest.status).toBe(401);
    const wrongRecipient = await postJson(
      harness.dispatch,
      '/email-otp/change-email',
      { ...input, email: 'other@example.com' },
      cookie
    );
    expect(wrongRecipient.status).toBe(400);

    const verified = await postJson(harness.dispatch, '/email-otp/change-email', input, cookie);
    expect(verified.status).toBe(200);
    expect(harness.tables.user[0]).toMatchObject({ email, emailVerified: true });

    const signedInAgain = await signInWithFacebook(harness);
    expect(sessionCookies(signedInAgain)).toContain('better-auth.session_token');
    expect(harness.tables.user).toHaveLength(1);
    expect(harness.tables.user[0]).toMatchObject({ email, emailVerified: true });
  });
});

describe('code storage', () => {
  it('stores each code as a keyed hash, never as the code or as an unkeyed digest of it', async () => {
    const harness = createHarness();
    const code = await sendLegacyVerification(harness);

    const row = harness.tables.verification.find(
      (item) => item.identifier === VERIFICATION_IDENTIFIER
    );
    const [storedHash] = String(row?.value).split(':');

    expect(storedHash).toBe(await createOtpHasher(SECRET)(code));
    expect(storedHash).not.toBe(code);
    expect(storedHash).not.toBe(createHash('sha256').update(code).digest('hex'));
    expect(storedHash).not.toBe(createHash('sha256').update(code).digest('base64url'));
  });
});

describe('verification and sign-in', () => {
  it('verifies an unverified account with its code and signs it in', async () => {
    const harness = createHarness();
    const code = await sendLegacyVerification(harness);

    const response = await postJson(harness.auth.handler, '/email-otp/verify-email', {
      email: EMAIL,
      otp: code,
    });
    const body = (await response.json()) as { status: boolean; token: string | null };

    expect(response.status).toBe(200);
    expect(body.status).toBe(true);
    expect(body.token).toEqual(expect.any(String));
    expect(response.headers.get('set-cookie')).toContain('better-auth.session_token');
    expect(harness.tables.user[0]?.emailVerified).toBe(true);
    expect(harness.tables.session).toHaveLength(1);
  });

  it('refuses a stored code for an already verified account and creates no session', async () => {
    const harness = createHarness();
    const code = await sendLegacyVerification(harness);
    await postJson(harness.auth.handler, '/email-otp/verify-email', { email: EMAIL, otp: code });
    const sessionsBefore = harness.tables.session.length;

    // A code planted for a verified account is the case the hook must refuse; the planted code is correct.
    const planted = await harness.auth.api.createVerificationOTP({
      body: { email: EMAIL, type: 'email-verification' },
    });
    const response = await postJson(harness.auth.handler, '/email-otp/verify-email', {
      email: EMAIL,
      otp: planted,
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_OTP' });
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(harness.tables.session).toHaveLength(sessionsBefore);
    expect(harness.tables.user[0]?.emailVerified).toBe(true);
  });

  it('does not store a verification code when a verified account asks for one, and answers like an unknown address', async () => {
    const harness = createHarness();
    const code = await sendLegacyVerification(harness);
    await postJson(harness.auth.handler, '/email-otp/verify-email', { email: EMAIL, otp: code });
    harness.advanceSeconds(30);
    const mailBefore = harness.sent.length;

    const verified = await postJson(harness.dispatch, '/email-otp/send-verification-otp', {
      email: EMAIL,
    });
    const unknown = await postJson(harness.dispatch, '/email-otp/send-verification-otp', {
      email: 'nobody@example.com',
    });

    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual(await unknown.json());
    expect(
      harness.tables.verification.filter((row) => row.identifier === VERIFICATION_IDENTIFIER)
    ).toHaveLength(0);
    expect(harness.sent).toHaveLength(mailBefore);
  });
});

describe('mail delivery', () => {
  it('answers a sign-in code request before the mail send finishes, so response time cannot reveal the account', async () => {
    const harness = createHarness();
    const release = harness.holdMail();

    try {
      const response = await Promise.race([
        postJson(harness.dispatch, '/email-otp/send-verification-otp', {
          email: EMAIL,
          type: 'sign-in',
        }),
        new Promise<typeof TIMEOUT_MARKER>((resolve) =>
          setTimeout(() => resolve(TIMEOUT_MARKER), 1000)
        ),
      ]);

      expect(response).not.toBe(TIMEOUT_MARKER);
      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(200);
    } finally {
      release();
    }
    await waitFor(() => harness.sent.some((mail) => mail.kind === 'signIn'));
  });

  it('keeps a failed mail send out of the response and out of the logs', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const harness = createHarness();
      harness.setMailFailure(true);

      const response = await postJson(harness.dispatch, '/email-otp/send-verification-otp', {
        email: EMAIL,
        type: 'sign-in',
      });
      expect(response.status).toBe(200);
      await waitFor(() => error.mock.calls.length > 0);

      expect(error).toHaveBeenCalledWith('Could not dispatch the one-time code email.');
      expect(JSON.stringify(error.mock.calls)).not.toContain(EMAIL);
    } finally {
      error.mockRestore();
    }
  });
});

describe('endpoints Better Auth itself refuses', () => {
  it.each([
    ['GET', '/verify-email?token=abc'],
    ['POST', '/sign-up/email'],
    ['POST', '/sign-in/email'],
    ['POST', '/email-otp/reset-password'],
    ['POST', '/send-verification-email'],
    ['POST', '/request-password-reset'],
    ['GET', `/email-otp/get-verification-otp?email=${EMAIL}&type=email-verification`],
    ['POST', '/email-otp/create-verification-otp'],
  ])('answers %s %s with 404 from the real instance', async (method, path) => {
    const harness = createHarness();

    const response = await harness.auth.handler(
      new Request(`${BASE_URL}/api/auth${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ email: EMAIL }) : undefined,
      })
    );

    expect(response.status).toBe(404);
  });
});

describe('passwordless email sign-in', () => {
  it('signs in a legacy unverified email account under its existing identity', async () => {
    const harness = createHarness();
    const verificationCode = await sendLegacyVerification(harness);
    const existing = harness.tables.user[0];
    const wrongPurpose = await postJson(harness.dispatch, '/sign-in/email-otp', {
      email: EMAIL,
      code: verificationCode,
    });
    expect(wrongPurpose.status).toBe(400);
    expect(harness.tables.session).toHaveLength(0);

    const send = await postJson(harness.dispatch, '/email-otp/send-verification-otp', {
      email: EMAIL,
      type: 'sign-in',
    });
    expect(send.status).toBe(200);
    await waitFor(() => harness.sent.length === 2);
    const signedIn = await postJson(harness.dispatch, '/sign-in/email-otp', {
      email: EMAIL,
      code: harness.sent[1]!.code,
    });

    expect(signedIn.status).toBe(200);
    expect(harness.tables.user).toHaveLength(1);
    expect(harness.tables.user[0]).toMatchObject({
      id: existing?.id,
      name: 'Asha Rao',
      emailVerified: true,
    });
  });

  it('creates a verified account only after code confirmation and reuses it on the next sign-in', async () => {
    const harness = createHarness();
    const send = () =>
      postJson(harness.dispatch, '/email-otp/send-verification-otp', {
        email: EMAIL,
        type: 'sign-in',
      });
    const signIn = (code: string) =>
      postJson(harness.dispatch, '/sign-in/email-otp', {
        email: EMAIL,
        code,
        role: 'admin',
        name: 'Untrusted name',
      });

    expect((await send()).status).toBe(200);
    expect(harness.tables.user).toHaveLength(0);
    await waitFor(() => harness.sent.length === 1);
    const firstCode = harness.sent[0]!.code;
    const firstSignIn = await signIn(firstCode);
    expect(firstSignIn.status).toBe(200);
    expect(sessionCookies(firstSignIn)).toContain('better-auth.session_token');
    const account = harness.tables.user[0];
    expect(account).toMatchObject({
      email: EMAIL,
      emailVerified: true,
      role: 'user',
      name: 'Asha',
    });
    expect(harness.tables.account).toHaveLength(0);
    expect((await signIn(firstCode)).status).toBe(400);

    harness.advanceSeconds(30);
    expect((await send()).status).toBe(200);
    await waitFor(() => harness.sent.length === 2);
    expect((await signIn(harness.sent[1]!.code)).status).toBe(200);
    expect(harness.tables.user).toHaveLength(1);
    expect(harness.tables.user[0]?.id).toBe(account?.id);
  });

  /** Runs the passwordless sign-in flow for the shared test address and returns the sign-in response. */
  async function signInWithCode(harness: Harness) {
    const sentBefore = harness.sent.length;
    await postJson(harness.dispatch, '/email-otp/send-verification-otp', {
      email: EMAIL,
      type: 'sign-in',
    });
    await waitFor(() => harness.sent.length === sentBefore + 1);
    return postJson(harness.dispatch, '/sign-in/email-otp', {
      email: EMAIL,
      code: harness.sent[sentBefore]!.code,
    });
  }

  it('provisions the billing account once for a new user and not again on the next sign-in', async () => {
    const provision = jest.fn(async (_userId: string) => undefined);
    const harness = createHarness(provision);

    expect((await signInWithCode(harness)).status).toBe(200);
    await waitFor(() => provision.mock.calls.length === 1);
    expect(provision).toHaveBeenCalledWith(harness.tables.user[0]?.id);

    harness.advanceSeconds(30);
    expect((await signInWithCode(harness)).status).toBe(200);
    expect(provision).toHaveBeenCalledTimes(1);
  });

  it('still signs the user in when provisioning fails, logging only a fixed message', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const provision = jest.fn(async (_userId: string) => {
      throw new Error('connection refused to db.internal with password hunter2');
    });
    const harness = createHarness(provision);

    const response = await signInWithCode(harness);
    await waitFor(() => provision.mock.calls.length === 1);

    expect(response.status).toBe(200);
    expect(sessionCookies(response)).toContain('better-auth.session_token');
    expect(harness.tables.session).toHaveLength(1);
    expect(consoleError).toHaveBeenCalledWith('Could not create the billing account for a new user.');
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('hunter2');
    consoleError.mockRestore();
  });
});
