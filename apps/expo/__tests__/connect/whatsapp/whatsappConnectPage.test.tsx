import { ApiError } from '@repo/api-client';
import type { WhatsappConnectCompleteResult } from '@repo/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StrictMode } from 'react';

import type { SetupEnvironment, SignupCallbacks } from '@/connect/whatsapp/types';
import { readConnectLinkOnce, readHeldTicket } from '@/connect/whatsapp/utils';
import { WhatsAppConnectPage } from '@/connect/whatsapp/whatsappConnectPage';

const TICKET = 'T'.repeat(43);
const WORKSPACE = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const ATTEMPT = '27c192dc-2546-4504-a680-8773a763bfd4';
const CODE = 'signup-code-value';
const FACEBOOK = 'https://www.facebook.com';
// Stands in for the window the launcher opened; only messages from it belong to the visit.
const POPUP = { name: 'signup-popup' };
const WEB_ORIGIN = 'https://app.sellerdesk.example';
const RETURN_URL = `${WEB_ORIGIN}/connect/return?attemptId=${ATTEMPT}&workspaceId=${WORKSPACE}`;
const FINISH = {
  type: 'WA_EMBEDDED_SIGNUP',
  event: 'FINISH',
  data: { waba_id: '111', phone_number_id: '222' },
};

/** A fake browser: the fragment, the message channel and the return navigation are all observable. */
function createEnvironment(fragment = `#ticket=${TICKET}&workspaceId=${WORKSPACE}`) {
  let handler: ((event: { origin: string; source: unknown; data: unknown }) => void) | undefined;
  let launches = 0;
  const unsubscribe = jest.fn(() => {
    handler = undefined;
  });
  const environment = {
    readFragment: jest.fn(() => fragment),
    clearFragment: jest.fn(),
    listenForMessages: jest.fn((next: typeof handler) => {
      handler = next;
      return unsubscribe;
    }),
    createNonce: jest.fn(() => `nonce-${++launches}`),
    openReturnUrl: jest.fn(),
    returnLinkPolicy: { webOrigin: WEB_ORIGIN, appScheme: 'sellerdesk' },
  } satisfies SetupEnvironment;
  // Delivers a window message to whoever is currently listening, from the launched window and echoing its nonce unless told otherwise.
  const emit = async (
    origin: string,
    data: unknown,
    options: { source?: unknown; nonce?: string | null; asString?: boolean } = {}
  ) => {
    const nonce = options.nonce === undefined ? `nonce-${launches}` : options.nonce;
    const body =
      typeof data === 'object' && data !== null && nonce !== null ? { ...data, nonce } : data;
    await act(async () =>
      handler?.({
        origin,
        source: 'source' in options ? options.source : POPUP,
        data: options.asString ? JSON.stringify(body) : body,
      })
    );
  };
  return { environment, emit, unsubscribe };
}

function result(
  overrides: Partial<WhatsappConnectCompleteResult> = {}
): WhatsappConnectCompleteResult {
  return {
    attemptId: ATTEMPT,
    status: 'completed',
    failureReason: null,
    returnUrl: RETURN_URL,
    ...overrides,
  };
}

/** Renders the page and returns handles to drive the dialog callbacks. */
async function setup({
  fragment,
  complete = jest.fn(async () => result()),
  withLauncher = true,
  strict = false,
  launched = { source: POPUP } as { source: unknown } | null,
}: {
  fragment?: string;
  complete?: jest.Mock;
  withLauncher?: boolean;
  strict?: boolean;
  launched?: { source: unknown } | null;
} = {}) {
  const env = createEnvironment(fragment);
  let callbacks: SignupCallbacks | undefined;
  const launchSignup = jest.fn((next: SignupCallbacks, _launch: { nonce: string }) => {
    callbacks = next;
    return launched;
  });
  const element = (completeRequest: jest.Mock, launcher: jest.Mock = launchSignup) => {
    const page = (
      <WhatsAppConnectPage
        complete={completeRequest}
        environment={env.environment}
        launchSignup={withLauncher ? launcher : undefined}
      />
    );
    return strict ? <StrictMode>{page}</StrictMode> : page;
  };
  const view = await render(element(complete));
  return {
    ...env,
    complete,
    launchSignup,
    unmount: async () => view.unmount(),
    rerenderWith: async (next: jest.Mock, nextLauncher?: jest.Mock) =>
      view.rerender(element(next, nextLauncher)),
    code: async (value = CODE) => act(async () => callbacks?.onCode(value)),
    abort: async (reason: 'dismissed' | 'failed') => act(async () => callbacks?.onAbort(reason)),
    start: async () =>
      fireEvent.press(screen.getByRole('button', { name: 'Continue with WhatsApp' })),
  };
}

// Fails when anything on screen contains a secret the flow holds.
function expectNoSecretsOnScreen() {
  const rendered = JSON.stringify(screen.toJSON());
  for (const secret of [TICKET, CODE]) expect(rendered).not.toContain(secret);
}

describe('WhatsAppConnectPage', () => {
  it('reads the ticket from the fragment once, clears it at once and shows the start button', async () => {
    const { environment } = await setup();
    expect(environment.clearFragment).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('header', { name: 'Connect WhatsApp' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Continue with WhatsApp' })).toBeOnTheScreen();
    expectNoSecretsOnScreen();
  });

  it('survives StrictMode double rendering without losing the link', async () => {
    const { environment } = await setup({ strict: true });
    expect(environment.clearFragment).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Continue with WhatsApp' })).toBeOnTheScreen();
  });

  it.each(['', '#ticket=short', `#ticket=${TICKET}&workspaceId=nope`])(
    'shows the neutral invalid-link state for the fragment %j and never calls the server',
    async (fragment) => {
      const { complete, environment } = await setup({ fragment });
      expect(screen.getByText('This setup link is no longer valid.')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Continue with WhatsApp' })).toBeNull();
      expect(environment.clearFragment).toHaveBeenCalledTimes(1);
      expect(complete).not.toHaveBeenCalled();
    }
  );

  it('says signup is unavailable when no launcher is wired, instead of offering a dead button', async () => {
    await setup({ withLauncher: false });
    expect(screen.getByText(/WhatsApp setup is not available right now/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Continue with WhatsApp' })).toBeNull();
  });

  it.each([
    ['the code before the event', true],
    ['the event before the code', false],
  ])('posts the held ticket, code and ids once, with %s', async (_label, codeFirst) => {
    const { complete, start, code, emit, environment, unsubscribe } = await setup();
    await start();
    expect(screen.getByText(/Finish connecting in the WhatsApp window/)).toBeOnTheScreen();
    if (codeFirst) {
      await code();
      expect(complete).not.toHaveBeenCalled();
      await emit(FACEBOOK, FINISH);
    } else {
      await emit(FACEBOOK, FINISH, { asString: true });
      expect(complete).not.toHaveBeenCalled();
      await code();
    }
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(
      WORKSPACE,
      { ticket: TICKET, code: CODE, wabaId: '111', phoneNumberId: '222' },
      { signal: expect.any(AbortSignal) }
    );
    expect(screen.getByText('Your WhatsApp number is connected.')).toBeOnTheScreen();
    expect(environment.openReturnUrl).toHaveBeenCalledWith(RETURN_URL);
    expect(unsubscribe).toHaveBeenCalled();
    expectNoSecretsOnScreen();
  });

  it('ignores messages from a look-alike origin and from other message types', async () => {
    const { complete, start, code, emit } = await setup();
    await start();
    await code();
    await emit('https://evilfacebook.com', FINISH);
    await emit('https://www.facebook.com.evil.com', FINISH);
    await emit(FACEBOOK, { type: 'SOMETHING_ELSE' });
    expect(complete).not.toHaveBeenCalled();
    expect(screen.getByText(/Finish connecting in the WhatsApp window/)).toBeOnTheScreen();
    await emit(FACEBOOK, FINISH);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('does not let a look-alike origin dismiss or fail the dialog', async () => {
    const { start, emit } = await setup();
    await start();
    await emit('https://evilfacebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL' });
    expect(screen.getByText(/Finish connecting in the WhatsApp window/)).toBeOnTheScreen();
  });

  it('posts only once even when the dialog repeats itself', async () => {
    const { complete, start, code, emit } = await setup({
      complete: jest.fn(() => new Promise<WhatsappConnectCompleteResult>(() => undefined)),
    });
    await start();
    await code();
    await emit(FACEBOOK, FINISH);
    await emit(FACEBOOK, FINISH);
    await code('another-code');
    expect(complete).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Connecting your number…')).toBeOnTheScreen();
  });

  it('shows a dismissal as nothing connected and never posts', async () => {
    const { complete, start, code, emit } = await setup();
    await start();
    await code();
    await emit(FACEBOOK, { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: {} });
    expect(
      screen.getByText('The WhatsApp window was closed before it finished.')
    ).toBeOnTheScreen();
    expect(screen.getByText(/Nothing was connected/)).toBeOnTheScreen();
    expect(complete).not.toHaveBeenCalled();
    await emit(FACEBOOK, FINISH);
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([
    ['an error event', { type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: {} }],
    [
      'a cancel with an error message',
      { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { error_message: 'x' } },
    ],
    ['a finish without ids', { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: {} }],
  ])('shows %s as a failure', async (_label, message) => {
    const { complete, start, emit } = await setup();
    await start();
    await emit(FACEBOOK, message);
    expect(screen.getByText('WhatsApp could not finish connecting.')).toBeOnTheScreen();
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([
    ['dismissed', 'The WhatsApp window was closed before it finished.'],
    ['failed', 'WhatsApp could not finish connecting.'],
  ] as const)('shows a launcher abort as %s', async (reason, text) => {
    const { start, abort, complete } = await setup();
    await start();
    await abort(reason);
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(complete).not.toHaveBeenCalled();
  });

  it('reports a launcher that throws as a failure', async () => {
    const env = createEnvironment();
    const launchSignup = jest.fn((): { source: unknown } => {
      throw new Error('sdk missing');
    });
    await render(
      <WhatsAppConnectPage
        complete={jest.fn()}
        environment={env.environment}
        launchSignup={launchSignup}
      />
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Continue with WhatsApp' }));
    expect(screen.getByText('WhatsApp could not finish connecting.')).toBeOnTheScreen();
  });

  it('treats a 409 as an invalid link and never retries', async () => {
    const complete = jest.fn(async () => {
      throw new ApiError(409, 'connect_attempt_invalid', 'x');
    });
    const { start, code, emit } = await setup({ complete });
    await start();
    await code();
    await emit(FACEBOOK, FINISH);
    expect(screen.getByText('This setup link is no longer valid.')).toBeOnTheScreen();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Continue with WhatsApp' })).toBeNull();
  });

  it.each([
    ['a network error', new Error('offline')],
    ['a server error', new ApiError(500, 'internal_error', 'x')],
  ])(
    'admits uncertainty after %s instead of claiming success or failure',
    async (_label, error) => {
      const complete = jest.fn(async () => {
        throw error;
      });
      const { start, code, emit, environment } = await setup({ complete });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(screen.getByText(/we do not know if your number was connected/)).toBeOnTheScreen();
      expect(complete).toHaveBeenCalledTimes(1);
      expect(environment.openReturnUrl).not.toHaveBeenCalled();
      expectNoSecretsOnScreen();
    }
  );

  it.each([
    ['failed', 'Your WhatsApp number could not be connected.'],
    ['unknown', 'We are still confirming your connection.'],
  ] as const)(
    'reports a %s outcome honestly and still returns to SellerDesk',
    async (status, text) => {
      const complete = jest.fn(async () =>
        result({ status, failureReason: status === 'failed' ? 'not_ready' : 'provider_timeout' })
      );
      const { start, code, emit, environment } = await setup({ complete });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(screen.getByText(text)).toBeOnTheScreen();
      expect(screen.queryByText('Your WhatsApp number is connected.')).toBeNull();
      expect(environment.openReturnUrl).toHaveBeenCalledWith(RETURN_URL);
    }
  );

  it('refuses a return link outside SellerDesk and offers no way to follow it', async () => {
    const complete = jest.fn(async () =>
      result({ returnUrl: 'https://evil.example/connect/return?x=1' })
    );
    const { start, code, emit, environment } = await setup({ complete });
    await start();
    await code();
    await emit(FACEBOOK, FINISH);
    expect(environment.openReturnUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Return to SellerDesk' })).toBeNull();
  });

  it('lets the person return again when the automatic return did not happen', async () => {
    const { start, code, emit, environment } = await setup();
    await start();
    await code();
    await emit(FACEBOOK, FINISH);
    await fireEvent.press(screen.getByRole('button', { name: 'Return to SellerDesk' }));
    expect(environment.openReturnUrl).toHaveBeenCalledTimes(2);
  });

  it('stops listening when the dialog is no longer being waited on', async () => {
    const { start, abort, unsubscribe } = await setup();
    await start();
    await abort('dismissed');
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('does nothing when Continue is pressed a second time while waiting', async () => {
    const { start, launchSignup } = await setup();
    await start();
    expect(screen.queryByRole('button', { name: 'Continue with WhatsApp' })).toBeNull();
    expect(launchSignup).toHaveBeenCalledTimes(1);
  });

  describe('exact origin, launched window and launch nonce', () => {
    it.each([
      'https://business.facebook.com',
      'https://m.facebook.com',
      'https://facebook.com',
      'https://www.facebook.com:8443',
      'http://www.facebook.com',
    ])("ignores a message from %s, which is not Meta's exact origin", async (origin) => {
      const { complete, start, code, emit } = await setup();
      await start();
      await code();
      await emit(origin, FINISH);
      expect(complete).not.toHaveBeenCalled();
      await emit(origin, { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: {} });
      expect(screen.getByText(/Finish connecting in the WhatsApp window/)).toBeOnTheScreen();
      await emit(FACEBOOK, FINISH);
      expect(complete).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['another window', { name: 'unrelated-window' }],
      ['no window', null],
      ['an undefined window', undefined],
    ])(
      'ignores a message that comes from %s instead of the launched dialog',
      async (_label, source) => {
        const { complete, start, code, emit } = await setup();
        await start();
        await code();
        await emit(FACEBOOK, FINISH, { source });
        await emit(FACEBOOK, { type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: {} }, { source });
        expect(complete).not.toHaveBeenCalled();
        expect(screen.getByText(/Finish connecting in the WhatsApp window/)).toBeOnTheScreen();
      }
    );

    it.each([
      ['no nonce', null],
      ['another nonce', 'nonce-99'],
      ['an empty nonce', ''],
    ])('ignores a message carrying %s', async (_label, nonce) => {
      const { complete, start, code, emit } = await setup();
      await start();
      await code();
      await emit(FACEBOOK, FINISH, { nonce });
      expect(complete).not.toHaveBeenCalled();
      expect(screen.getByText(/Finish connecting in the WhatsApp window/)).toBeOnTheScreen();
    });

    it('gives the launcher a fresh nonce and the messages must echo that one', async () => {
      const { start, launchSignup, environment } = await setup();
      await start();
      expect(environment.createNonce).toHaveBeenCalledTimes(1);
      expect(launchSignup).toHaveBeenCalledWith(expect.any(Object), { nonce: 'nonce-1' });
    });

    it.each([
      ['no launched window', null],
      ['a launch without a source', { source: undefined }],
    ])('fails closed when the launcher returns %s', async (_label, launched) => {
      const { complete, start, code, unsubscribe } = await setup({ launched });
      await start();
      await code();
      expect(screen.getByText('WhatsApp could not finish connecting.')).toBeOnTheScreen();
      expect(complete).not.toHaveBeenCalled();
      expect(unsubscribe).toHaveBeenCalled();
    });
  });

  describe('one live visit', () => {
    const pending = () =>
      jest.fn(() => new Promise<WhatsappConnectCompleteResult>(() => undefined));

    it('ignores a later abort, message or code once the result was submitted', async () => {
      const { complete, start, code, emit, abort } = await setup({ complete: pending() });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(complete).toHaveBeenCalledTimes(1);
      await abort('failed');
      await emit(FACEBOOK, { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: {} });
      await emit(FACEBOOK, { type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: {} });
      await code('another-code');
      expect(screen.getByText('Connecting your number…')).toBeOnTheScreen();
      expect(complete).toHaveBeenCalledTimes(1);
    });

    it('forgets the ticket, code and ids as soon as they are submitted, not when the answer comes', async () => {
      const { environment, start, code, emit } = await setup({ complete: pending() });
      expect(readHeldTicket(environment)).toBe(TICKET);
      await start();
      // The visit took its own copy of the ticket, so the environment no longer holds one.
      expect(readHeldTicket(environment)).toBeNull();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(readHeldTicket(environment)).toBeNull();
      expectNoSecretsOnScreen();
    });

    it('aborts the request, ignores its late answer and never navigates after unmount', async () => {
      let resolve: (value: WhatsappConnectCompleteResult) => void = () => undefined;
      const complete = jest.fn(
        () => new Promise<WhatsappConnectCompleteResult>((done) => (resolve = done))
      );
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const { start, code, emit, environment, unmount } = await setup({ complete });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      const signal = (
        complete.mock.calls[0] as unknown as [string, unknown, { signal: AbortSignal }]
      )[2].signal;
      expect(signal.aborted).toBe(false);
      await unmount();
      expect(signal.aborted).toBe(true);
      await act(async () => resolve(result()));
      expect(environment.openReturnUrl).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    });

    it('drops a late failure after unmount without touching state', async () => {
      let reject: (error: Error) => void = () => undefined;
      const complete = jest.fn(
        () => new Promise<WhatsappConnectCompleteResult>((_done, fail) => (reject = fail))
      );
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const { start, code, emit, unmount } = await setup({ complete });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      await unmount();
      await act(async () => reject(new Error('offline')));
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    });

    it('stops listening, forgets the ticket and ignores the dialog when unmounted while waiting', async () => {
      const { complete, start, code, emit, environment, unsubscribe, unmount } = await setup();
      await start();
      await unmount();
      expect(unsubscribe).toHaveBeenCalled();
      expect(readHeldTicket(environment)).toBeNull();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(complete).not.toHaveBeenCalled();
    });

    it('ends the visit when the client is replaced: the old request is aborted and its answer ignored', async () => {
      let resolve: (value: WhatsappConnectCompleteResult) => void = () => undefined;
      const first = jest.fn(
        () => new Promise<WhatsappConnectCompleteResult>((done) => (resolve = done))
      );
      const second = jest.fn(async () => result());
      const { start, code, emit, environment, rerenderWith } = await setup({ complete: first });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      const signal = (
        first.mock.calls[0] as unknown as [string, unknown, { signal: AbortSignal }]
      )[2].signal;
      await rerenderWith(second);
      expect(signal.aborted).toBe(true);
      await act(async () => resolve(result()));
      expect(environment.openReturnUrl).not.toHaveBeenCalled();
      expect(second).not.toHaveBeenCalled();
      expect(screen.getByText('This setup link is no longer valid.')).toBeOnTheScreen();
    });

    it('runs the whole flow once under StrictMode', async () => {
      const { complete, start, code, emit, environment } = await setup({ strict: true });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(environment.openReturnUrl).toHaveBeenCalledWith(RETURN_URL);
    });

    it.each([
      [
        'another attempt',
        `${WEB_ORIGIN}/connect/return?attemptId=${WORKSPACE}&workspaceId=${WORKSPACE}`,
      ],
      [
        'another workspace',
        `${WEB_ORIGIN}/connect/return?attemptId=${ATTEMPT}&workspaceId=${ATTEMPT}`,
      ],
    ])('does not follow a return link for %s', async (_label, returnUrl) => {
      const complete = jest.fn(async () => result({ returnUrl }));
      const { start, code, emit, environment } = await setup({ complete });
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(environment.openReturnUrl).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Return to SellerDesk' })).toBeNull();
    });

    it('fails the launch and closes the window when the launcher fires a callback before it returns', async () => {
      const env = createEnvironment();
      const close = jest.fn();
      const launchSignup = jest.fn((callbacks: SignupCallbacks) => {
        callbacks.onCode('early-code');
        return { source: POPUP, close };
      });
      const complete = jest.fn();
      await render(
        <WhatsAppConnectPage
          complete={complete}
          environment={env.environment}
          launchSignup={launchSignup}
        />
      );
      await fireEvent.press(screen.getByRole('button', { name: 'Continue with WhatsApp' }));
      expect(screen.getByText('WhatsApp could not finish connecting.')).toBeOnTheScreen();
      expect(close).toHaveBeenCalled();
      await env.emit(FACEBOOK, FINISH);
      expect(complete).not.toHaveBeenCalled();
    });

    it('closes the window it just opened when the page was unmounted while the launcher ran', async () => {
      const env = createEnvironment();
      const close = jest.fn();
      let unmountPage: () => void = () => undefined;
      const launchSignup = jest.fn(() => {
        unmountPage();
        return { source: POPUP, close };
      });
      const complete = jest.fn();
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const view = await render(
        <WhatsAppConnectPage
          complete={complete}
          environment={env.environment}
          launchSignup={launchSignup}
        />
      );
      unmountPage = () => view.unmount();
      await fireEvent.press(screen.getByRole('button', { name: 'Continue with WhatsApp' }));
      expect(close).toHaveBeenCalled();
      await env.emit(FACEBOOK, FINISH);
      expect(complete).not.toHaveBeenCalled();
      expect(env.environment.openReturnUrl).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    });

    it('closes the dialog when the visit is ended by unmounting', async () => {
      const close = jest.fn();
      const { start, unmount } = await setup({ launched: { source: POPUP, close } as never });
      await start();
      await unmount();
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('does not release a ticket held for another page when this visit finishes', async () => {
      const other = createEnvironment();
      readConnectLinkOnce(other.environment);
      const { start, code, emit } = await setup();
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      expect(screen.getByText('Your WhatsApp number is connected.')).toBeOnTheScreen();
      expect(readHeldTicket(other.environment)).toBe(TICKET);
    });

    it('returns manually only for its own finished result and never after the client was replaced', async () => {
      const { start, code, emit, environment, rerenderWith } = await setup();
      await start();
      await code();
      await emit(FACEBOOK, FINISH);
      await fireEvent.press(screen.getByRole('button', { name: 'Return to SellerDesk' }));
      expect(environment.openReturnUrl).toHaveBeenCalledTimes(2);
      await rerenderWith(jest.fn());
      expect(screen.queryByRole('button', { name: 'Return to SellerDesk' })).toBeNull();
      expect(environment.openReturnUrl).toHaveBeenCalledTimes(2);
    });

    describe('handlers kept from an earlier render', () => {
      // Captures the element's own click handler now, then runs it later, after the page has moved on.
      const pressHandler = (name: string) => {
        const handler = screen.getByRole('button', { name }).props.onClick as (
          event: unknown
        ) => void;
        const event = {
          nativeEvent: {},
          stopPropagation: () => undefined,
          preventDefault: () => undefined,
        };
        return () => act(async () => handler(event));
      };

      it('does nothing when a retained start handler runs after the client was replaced', async () => {
        const { launchSignup, environment, rerenderWith } = await setup();
        const staleStart = pressHandler('Continue with WhatsApp');
        await rerenderWith(jest.fn(async () => result()));
        await staleStart();
        expect(launchSignup).not.toHaveBeenCalled();
        expect(environment.createNonce).not.toHaveBeenCalled();
        expect(environment.listenForMessages).not.toHaveBeenCalled();
        expect(environment.openReturnUrl).not.toHaveBeenCalled();
        expect(screen.getByText('This setup link is no longer valid.')).toBeOnTheScreen();
      });

      it('retires the old launcher when it is replaced: the old one is never called, even by a retained handler', async () => {
        const { launchSignup, environment, rerenderWith, complete } = await setup();
        const staleStart = pressHandler('Continue with WhatsApp');
        const replacement = jest.fn(() => ({ source: POPUP }));
        await rerenderWith(complete, replacement);
        await staleStart();
        expect(launchSignup).not.toHaveBeenCalled();
        expect(replacement).not.toHaveBeenCalled();
        expect(environment.createNonce).not.toHaveBeenCalled();
        expect(environment.listenForMessages).not.toHaveBeenCalled();
      });

      it('ends a visit and closes its window when the launcher is replaced mid-visit', async () => {
        const close = jest.fn();
        const { start, code, emit, rerenderWith, complete, environment } = await setup({
          launched: { source: POPUP, close } as never,
        });
        await start();
        await rerenderWith(complete, jest.fn());
        expect(close).toHaveBeenCalledTimes(1);
        await code();
        await emit(FACEBOOK, FINISH);
        expect(complete).not.toHaveBeenCalled();
        expect(environment.openReturnUrl).not.toHaveBeenCalled();
      });

      it('does not navigate from a retained return handler after the client was replaced', async () => {
        const { start, code, emit, environment, rerenderWith } = await setup();
        await start();
        await code();
        await emit(FACEBOOK, FINISH);
        const staleReturn = pressHandler('Return to SellerDesk');
        expect(environment.openReturnUrl).toHaveBeenCalledTimes(1);
        await rerenderWith(jest.fn(async () => result()));
        await staleReturn();
        expect(environment.openReturnUrl).toHaveBeenCalledTimes(1);
      });

      it('does not navigate from a retained return handler after the page unmounted', async () => {
        const { start, code, emit, environment, unmount } = await setup();
        await start();
        await code();
        await emit(FACEBOOK, FINISH);
        const staleReturn = pressHandler('Return to SellerDesk');
        await unmount();
        await staleReturn();
        expect(environment.openReturnUrl).toHaveBeenCalledTimes(1);
      });

      it('does nothing when a retained start handler runs after unmount', async () => {
        const { launchSignup, environment, unmount } = await setup();
        const staleStart = pressHandler('Continue with WhatsApp');
        await unmount();
        await staleStart();
        expect(launchSignup).not.toHaveBeenCalled();
        expect(environment.createNonce).not.toHaveBeenCalled();
        expect(environment.listenForMessages).not.toHaveBeenCalled();
      });

      it('still starts from the current handler after a re-render with the same configuration', async () => {
        const { launchSignup, rerenderWith, complete, start } = await setup();
        await rerenderWith(complete);
        await start();
        expect(launchSignup).toHaveBeenCalledTimes(1);
      });
    });
  });
});
