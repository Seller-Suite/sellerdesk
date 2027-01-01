import { ApiError } from '@repo/api-client';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StrictMode } from 'react';
import { Dimensions } from 'react-native';

import {
  SyntheticInstagramConnect,
  type SyntheticInstagramConnectProps,
} from '@/connect/instagram/syntheticLifecycle';

const mockPressHandlers = new Map<string, () => unknown>();

jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    // Records each button's latest handler by label so a test can keep it past its opening's retirement.
    Button: (props: { label: string; onPress?: () => unknown }) => {
      if (props.onPress) mockPressHandlers.set(props.label, props.onPress);
      return createElement(actual.Button, props);
    },
  };
});

const WORKSPACE = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const OTHER_WORKSPACE = '0c1b7b1e-5a52-4a0c-9c51-3f1a3b3a9f10';
const ATTEMPT = '27c192dc-2546-4504-a680-8773a763bfd4';
const CHANNEL = '81366ccb-dd14-4ad3-8312-de576969d5a2';
const USER = '6ed3b33d-8337-4716-bfc9-b48fcc5b1f0f';
const MEMBER = '9af8e62b-e870-4e53-94eb-babb7d8b31bf';
const ORIGIN = 'https://app.example.test';
const TICKET = 'T'.repeat(43);
/** Builds the setup link the server would return for a workspace. */
const setupUrl = (workspaceId = WORKSPACE) =>
  `${ORIGIN}/connect/instagram#workspaceId=${workspaceId}&ticket=${TICKET}`;
/** A start response for the attempt in the given workspace. */
const started = (workspaceId = WORKSPACE) => ({
  attemptId: ATTEMPT,
  setupUrl: setupUrl(workspaceId),
  expiresAt: '2027-01-02T00:00:00Z',
});
/** A status response for the attempt, with any field overridden. */
const status = (overrides: Record<string, unknown> = {}) => ({
  attemptId: ATTEMPT,
  channelType: 'instagram',
  status: 'open',
  failureReason: null,
  resultChannelId: null,
  expiresAt: '2027-01-02T00:00:00Z',
  ...overrides,
});
/** An error the server raises when it refuses this caller. */
const refusal = (code: number) => new ApiError(code, 'unknown_error', 'Request failed');
/** The error a failed network request raises. */
const offline = () => new TypeError('Network request failed');

type Port = SyntheticInstagramConnectProps['port'];

/** A port whose two calls are jest mocks, so each test scripts exactly the answers it needs. */
function fixture(overrides: Partial<SyntheticInstagramConnectProps> = {}) {
  const controller = new AbortController();
  const startAttempt = jest.fn<
    ReturnType<Port['startAttempt']>,
    Parameters<Port['startAttempt']>
  >();
  const readAttempt = jest.fn<ReturnType<Port['readAttempt']>, Parameters<Port['readAttempt']>>();
  const props: SyntheticInstagramConnectProps = {
    enabled: true,
    scope: {
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      actorUserId: USER,
      permissions: ['channels.manage'],
      authSignal: controller.signal,
    },
    port: { trustedSetupOrigin: ORIGIN, startAttempt, readAttempt },
    openSyntheticSetup: jest.fn(),
    ...overrides,
  };
  return { props, startAttempt, readAttempt, controller };
}

/** Sets the window width that useWindowDimensions reports; Jest does not lay out real CSS. */
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Swap = 'port' | 'launcher' | 'auth';
const SWAPS: readonly Swap[] = ['port', 'launcher', 'auth'];

/** Props with one callback replaced by a fresh identity, plus the fresh mocks to assert on. */
function swapped(ctx: ReturnType<typeof fixture>, kind: Swap) {
  const next = fixture();
  const props: SyntheticInstagramConnectProps =
    kind === 'port'
      ? { ...ctx.props, port: next.props.port }
      : kind === 'launcher'
        ? { ...ctx.props, openSyntheticSetup: next.props.openSyntheticSetup }
        : { ...ctx.props, scope: { ...ctx.props.scope, authSignal: next.props.scope.authSignal } };
  return { props, next };
}

/** Asserts nothing was requested or opened through the replacement, or through the original after retirement. */
function expectNothingDispatched(
  ctx: ReturnType<typeof fixture>,
  next: ReturnType<typeof fixture>,
  expectedStarts = 1
) {
  expect(ctx.startAttempt).toHaveBeenCalledTimes(expectedStarts);
  expect(next.startAttempt).not.toHaveBeenCalled();
  expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
  expect(next.props.openSyntheticSetup).not.toHaveBeenCalled();
}

/** The press handler the host last gave the button with this name; kept to call after the UI moved on. */
function retainPress(name: string): () => unknown {
  const handler = mockPressHandlers.get(name);
  if (!handler) throw new Error(`No press handler recorded for ${name}`);
  return handler;
}

/** Calls a retained handler the way the runtime would, outside any fresh render. */
async function callRetained(handler: () => unknown) {
  await act(async () => {
    await handler();
  });
}

const SECOND_ATTEMPT = '5d6e2f9a-7b1c-4e3d-8a4f-1c2b3d4e5f60';

/** Presses the button with this accessible name. */
async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}
/** Looks a button up by name without failing when it is absent. */
const button = (name: string) => screen.queryByRole('button', { name });

/** Starts a new attempt and reads its status, with the read answered by `read`. */
async function startAndCheck(ctx: ReturnType<typeof fixture>, read: unknown) {
  ctx.startAttempt.mockResolvedValueOnce(started());
  ctx.readAttempt.mockResolvedValueOnce(read);
  await press('Connect Instagram');
  await press('Check setup status');
}

beforeEach(() => {
  setWindowWidth(1024);
  mockPressHandlers.clear();
});

describe('SyntheticInstagramConnect staged host', () => {
  describe('default-off and permission', () => {
    it('is off unless enabled: no buttons and no request', async () => {
      const ctx = fixture({ enabled: undefined });
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      expect(screen.getByTestId('instagram-connect-disabled')).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expect(ctx.startAttempt).not.toHaveBeenCalled();
      expect(ctx.readAttempt).not.toHaveBeenCalled();
    });

    it('shows a denial without a request for a member without channels.manage', async () => {
      const ctx = fixture({
        scope: { ...fixture().props.scope, permissions: ['inbox.read', 'inbox.reply'] },
        channel: { channelId: CHANNEL, state: 'reauthorization_required' },
      });
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      expect(screen.getByText('You cannot connect Instagram')).toBeOnTheScreen();
      expect(screen.getByText(/Ask an owner or admin/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expect(ctx.startAttempt).not.toHaveBeenCalled();
    });

    it('refuses an untrusted setup origin before any request', async () => {
      const ctx = fixture();
      ctx.props.port = { ...ctx.props.port, trustedSetupOrigin: 'http://app.example.test' };
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      expect(screen.getByTestId('instagram-connect-unavailable')).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expect(ctx.startAttempt).not.toHaveBeenCalled();
    });

    it('drops an in-flight visit the moment channels.manage is lost', async () => {
      const ctx = fixture();
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(ctx.startAttempt.mock.calls[0]?.[1].signal.aborted).toBe(false);
      await view.rerender(
        <SyntheticInstagramConnect {...ctx.props} scope={{ ...ctx.props.scope, permissions: [] }} />
      );
      expect(screen.getByTestId('instagram-connect-denied')).toBeOnTheScreen();
      expect(ctx.startAttempt.mock.calls[0]?.[1].signal.aborted).toBe(true);
      await act(async () => pending.resolve(started()));
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
    });
  });

  describe('connect', () => {
    it('starts once under StrictMode, opens the validated page once, and never renders the ticket', async () => {
      const ctx = fixture();
      await render(
        <StrictMode>
          <SyntheticInstagramConnect {...ctx.props} />
        </StrictMode>
      );
      expect(screen.getByText(/Staged preview only/)).toBeOnTheScreen();
      ctx.startAttempt.mockResolvedValueOnce(started());
      await press('Connect Instagram');
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      expect(ctx.startAttempt.mock.calls[0]?.[0]).toEqual({
        workspaceId: WORKSPACE,
        returnTarget: 'web',
      });
      expect(ctx.props.openSyntheticSetup).toHaveBeenCalledTimes(1);
      expect(ctx.props.openSyntheticSetup).toHaveBeenCalledWith(setupUrl());
      expect(screen.queryByText(new RegExp(TICKET))).not.toBeOnTheScreen();
      expect(screen.queryByText(/connect\/instagram/)).not.toBeOnTheScreen();
      expect(button('Connect Instagram')).not.toBeOnTheScreen();
      ctx.readAttempt.mockResolvedValueOnce(
        status({ status: 'completed', resultChannelId: CHANNEL })
      );
      await press('Check setup status');
      expect(ctx.readAttempt).toHaveBeenCalledWith(WORKSPACE, ATTEMPT, expect.anything());
      expect(
        screen.getByText(/describes the attempt, not the channel’s present health/)
      ).toBeOnTheScreen();
      expect(ctx.props.openSyntheticSetup).toHaveBeenCalledTimes(1);
      expect(button('Start another attempt')).not.toBeOnTheScreen();
      expect(button('Disconnect Instagram')).not.toBeOnTheScreen();
    });

    it('keeps the attempt and offers a status read when opening the page throws', async () => {
      const ctx = fixture();
      (ctx.props.openSyntheticSetup as jest.Mock).mockImplementation(() => {
        throw new Error('blocked');
      });
      ctx.startAttempt.mockResolvedValueOnce(started());
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(button('Check setup status')).toBeOnTheScreen();
    });

    it('treats a setup link for another workspace or page as unconfirmed and opens nothing', async () => {
      for (const result of [
        started(OTHER_WORKSPACE),
        { ...started(), setupUrl: `${ORIGIN}/connect/whatsapp#ticket=${TICKET}` },
      ]) {
        const ctx = fixture();
        ctx.startAttempt.mockResolvedValueOnce(result);
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        await press('Connect Instagram');
        expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
        expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
        expect(screen.queryByRole('button')).not.toBeOnTheScreen();
        await view.unmount();
      }
    });

    it('does not start again while a start is in flight', async () => {
      const ctx = fixture();
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(screen.getByText('Starting…')).toBeOnTheScreen();
      expect(button('Connect Instagram')).not.toBeOnTheScreen();
      await act(async () => pending.resolve(started()));
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
    });
  });

  describe('reconnect and disconnected states', () => {
    it.each([
      ['reauthorization_required', /needs to be reconnected/],
      ['disconnected', /Instagram is disconnected/],
      ['error', /connection problem/],
    ] as const)('offers a same-account reconnect for %s', async (state, copy) => {
      const ctx = fixture({ channel: { channelId: CHANNEL, state } });
      ctx.startAttempt.mockResolvedValueOnce(started());
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      expect(screen.getByText(copy)).toBeOnTheScreen();
      expect(screen.getByText(/same Instagram account that is already linked/)).toBeOnTheScreen();
      await press('Reconnect Instagram');
      expect(ctx.startAttempt.mock.calls[0]?.[0]).toEqual({
        workspaceId: WORKSPACE,
        returnTarget: 'web',
        reconnectChannelId: CHANNEL,
      });
    });

    it('offers no start for a connected or connecting channel', async () => {
      for (const state of ['connected', 'connecting'] as const) {
        const ctx = fixture({ channel: { channelId: CHANNEL, state } });
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        expect(screen.queryByRole('button')).not.toBeOnTheScreen();
        await view.unmount();
      }
    });

    it('explains a wrong-account reconnect and offers a fresh attempt on the same channel', async () => {
      const ctx = fixture({ channel: { channelId: CHANNEL, state: 'reauthorization_required' } });
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheckReconnect(
        ctx,
        status({ status: 'failed', failureReason: 'wrong_account' })
      );
      expect(
        screen.getByText(/different Instagram account from the one already linked/)
      ).toBeOnTheScreen();
      ctx.startAttempt.mockResolvedValueOnce(started());
      await press('Start another attempt');
      await press('Reconnect Instagram');
      expect(ctx.startAttempt).toHaveBeenCalledTimes(2);
      expect(ctx.startAttempt.mock.calls[1]?.[0]).toMatchObject({ reconnectChannelId: CHANNEL });
    });

    it('retires an in-flight start when the channel changes state: unconfirmed, late answer dropped', async () => {
      const ctx = fixture({ channel: { channelId: CHANNEL, state: 'reauthorization_required' } });
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Reconnect Instagram');
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          channel={{ channelId: CHANNEL, state: 'connected' }}
        />
      );
      await act(async () => pending.resolve(started()));
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
      expect(screen.getByText('Instagram is connected.')).toBeOnTheScreen();
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    });

    it('keeps the reconnect offer while the channel moves between states that need one', async () => {
      const ctx = fixture({ channel: { channelId: CHANNEL, state: 'reauthorization_required' } });
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          channel={{ channelId: CHANNEL, state: 'error' }}
        />
      );
      expect(button('Reconnect Instagram')).toBeOnTheScreen();
    });
  });

  describe('attempt results', () => {
    it.each([
      ['cancelled', null, /Setup was cancelled/],
      ['expired', null, /setup link expired/],
      ['failed', 'provider_rejected', /declined the connection/],
      ['failed', 'provider_timeout', /took too long/],
      ['failed', 'superseded', /newer setup attempt/],
      ['failed', null, /could not finish connecting/],
    ] as const)('shows %s (%s) and offers a new attempt', async (result, reason, copy) => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheck(ctx, status({ status: result, failureReason: reason }));
      expect(screen.getByText(copy)).toBeOnTheScreen();
      await press('Start another attempt');
      expect(button('Connect Instagram')).toBeOnTheScreen();
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
    });

    it.each([
      [status({ status: 'open' }), /Waiting for you to finish/],
      [status({ status: 'calling_provider' }), /confirming the connection/],
      [status({ status: 'unknown' }), /still confirming/],
      [status({ status: 'failed', failureReason: 'forbidden' }), /do not have permission/],
    ])('offers only another status read for %#', async (read, copy) => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheck(ctx, read);
      expect(screen.getByText(copy)).toBeOnTheScreen();
      expect(button('Start another attempt')).not.toBeOnTheScreen();
      expect(button('Check setup status')).toBeOnTheScreen();
    });
  });

  describe('offline and failure states', () => {
    it('treats a network failure on start as unconfirmed: one call, no retry, no button', async () => {
      const ctx = fixture();
      ctx.startAttempt.mockRejectedValueOnce(offline());
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
      expect(screen.getByText(/may have reached SellerDesk/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expect(button('Try again')).not.toBeOnTheScreen();
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
    });

    it('does not retry a server error on start', async () => {
      const ctx = fixture();
      ctx.startAttempt.mockRejectedValueOnce(new ApiError(500, 'unknown_error', 'x'));
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
    });

    it.each([401, 403, 404])('ends the visit on a %i from start', async (code) => {
      const ctx = fixture();
      ctx.startAttempt.mockRejectedValueOnce(refusal(code));
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(screen.getByText(/no longer has access/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    });

    it('clears an earlier result on a refused status read and offers nothing more', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheck(ctx, status({ status: 'calling_provider' }));
      ctx.readAttempt.mockRejectedValueOnce(refusal(404));
      await press('Check setup status');
      expect(screen.getByText(/no longer has access/)).toBeOnTheScreen();
      expect(screen.queryByText(/confirming the connection/)).not.toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    });

    it('keeps the last verified result when a status read is offline, and allows another read', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheck(ctx, status({ status: 'calling_provider' }));
      ctx.readAttempt.mockRejectedValueOnce(offline());
      await press('Check setup status');
      expect(screen.getByText(/could not reach SellerDesk/)).toBeOnTheScreen();
      expect(screen.getByText(/confirming the connection/)).toBeOnTheScreen();
      ctx.readAttempt.mockResolvedValueOnce(
        status({ status: 'completed', resultChannelId: CHANNEL })
      );
      await press('Check setup status');
      expect(screen.queryByText(/could not reach SellerDesk/)).not.toBeOnTheScreen();
      expect(screen.getByText(/describes the attempt/)).toBeOnTheScreen();
    });

    it('shows a generic read failure for a server error and allows another read', async () => {
      const ctx = fixture();
      ctx.startAttempt.mockResolvedValueOnce(started());
      ctx.readAttempt.mockRejectedValueOnce(new ApiError(500, 'unknown_error', 'x'));
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      await press('Check setup status');
      expect(screen.getByText(/could not read the status right now/)).toBeOnTheScreen();
      expect(button('Check setup status')).toBeOnTheScreen();
    });

    it('never shows a status that is another channel, another attempt, or malformed', async () => {
      for (const read of [
        status({ channelType: 'whatsapp', status: 'completed' }),
        status({ attemptId: '0c1b7b1e-5a52-4a0c-9c51-3f1a3b3a9f10', status: 'completed' }),
        { status: 'completed' },
      ]) {
        const ctx = fixture();
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        await startAndCheck(ctx, read);
        expect(screen.getByText(/could not be trusted/)).toBeOnTheScreen();
        expect(screen.queryByText(/describes the attempt/)).not.toBeOnTheScreen();
        expect(button('Start another attempt')).not.toBeOnTheScreen();
        await view.unmount();
      }
    });
  });

  describe('retired callbacks and current workspace', () => {
    it('ends the visit when auth is retired and drops a late start, even for the same user', async () => {
      const ctx = fixture();
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      await act(async () => ctx.controller.abort());
      expect(screen.getByText(/no longer has access/)).toBeOnTheScreen();
      await act(async () => pending.resolve(started()));
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expect(ctx.startAttempt.mock.calls[0]?.[1].signal.aborted).toBe(true);
    });

    it('starts refused when the auth signal is already aborted', async () => {
      const ctx = fixture();
      ctx.controller.abort();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      expect(screen.getByText(/no longer has access/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    });

    it('never opens an old workspace link after A → B → A', async () => {
      const ctx = fixture();
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      const scopeB = { ...ctx.props.scope, workspaceId: OTHER_WORKSPACE };
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} scope={scopeB} />);
      expect(screen.getByRole('button', { name: 'Connect Instagram' })).toBeOnTheScreen();
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} />);
      await act(async () => pending.resolve(started()));
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Connect Instagram' })).toBeOnTheScreen();
    });

    it('requests for the current workspace only, and refuses another workspace’s link', async () => {
      const ctx = fixture();
      const scopeB = { ...ctx.props.scope, workspaceId: OTHER_WORKSPACE };
      ctx.startAttempt.mockResolvedValueOnce(started(WORKSPACE));
      await render(<SyntheticInstagramConnect {...ctx.props} scope={scopeB} />);
      await press('Connect Instagram');
      expect(ctx.startAttempt.mock.calls[0]?.[0].workspaceId).toBe(OTHER_WORKSPACE);
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
    });

    it('aborts in-flight requests on unmount', async () => {
      const ctx = fixture();
      ctx.startAttempt.mockReturnValueOnce(new Promise(() => undefined));
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      await view.unmount();
      expect(ctx.startAttempt.mock.calls[0]?.[1].signal.aborted).toBe(true);
    });
  });

  describe('latch across callback identity', () => {
    it.each(SWAPS)('turns an in-flight start unconfirmed when the %s is replaced', async (kind) => {
      const ctx = fixture();
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      const { props, next } = swapped(ctx, kind);
      await view.rerender(<SyntheticInstagramConnect {...props} />);
      expect(ctx.startAttempt.mock.calls[0]?.[1].signal.aborted).toBe(true);
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      await act(async () => pending.resolve(started()));
      expectNothingDispatched(ctx, next);
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    });

    it.each(SWAPS)('keeps an unconfirmed start latched when the %s is replaced', async (kind) => {
      const ctx = fixture();
      ctx.startAttempt.mockRejectedValueOnce(offline());
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      const { props, next } = swapped(ctx, kind);
      await view.rerender(<SyntheticInstagramConnect {...props} />);
      await view.rerender(
        <SyntheticInstagramConnect
          {...props}
          openSyntheticSetup={(url) => next.props.openSyntheticSetup(url)}
        />
      );
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expectNothingDispatched(ctx, next);
    });

    it.each(SWAPS)('keeps a refusal latched when the %s is replaced', async (kind) => {
      const ctx = fixture();
      ctx.startAttempt.mockRejectedValueOnce(refusal(403));
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      const { props, next } = swapped(ctx, kind);
      await view.rerender(<SyntheticInstagramConnect {...props} />);
      expect(screen.getByTestId('instagram-connect-refused')).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expectNothingDispatched(ctx, next);
    });

    it('keeps a retired-auth refusal when a fresh signal for the same actor arrives', async () => {
      const ctx = fixture();
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await act(async () => ctx.controller.abort());
      expect(screen.getByTestId('instagram-connect-refused')).toBeOnTheScreen();
      const { props, next } = swapped(ctx, 'auth');
      await view.rerender(<SyntheticInstagramConnect {...props} />);
      expect(screen.getByTestId('instagram-connect-refused')).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expectNothingDispatched(ctx, next, 0);
    });

    it('refuses the opening when the replacement auth signal is already retired', async () => {
      const ctx = fixture();
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      const next = fixture();
      next.controller.abort();
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          scope={{ ...ctx.props.scope, authSignal: next.controller.signal }}
        />
      );
      expect(screen.getByTestId('instagram-connect-refused')).toBeOnTheScreen();
      await act(async () => pending.resolve(started()));
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
    });

    it.each(SWAPS)(
      'keeps the attempt, and drops a late read, when the %s is replaced mid-check',
      async (kind) => {
        const ctx = fixture();
        ctx.startAttempt.mockResolvedValueOnce(started());
        ctx.readAttempt.mockResolvedValueOnce(status({ status: 'calling_provider' }));
        const pending = deferred<unknown>();
        ctx.readAttempt.mockReturnValueOnce(pending.promise);
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        await press('Connect Instagram');
        await press('Check setup status');
        await press('Check setup status');
        expect(button('Check setup status')).toBeDisabled();
        const { props, next } = swapped(ctx, kind);
        await view.rerender(<SyntheticInstagramConnect {...props} />);
        expect(ctx.readAttempt.mock.calls[1]?.[2].signal.aborted).toBe(true);
        await act(async () =>
          pending.resolve(status({ status: 'completed', resultChannelId: CHANNEL }))
        );
        expect(screen.queryByText(/describes the attempt/)).not.toBeOnTheScreen();
        expect(screen.getByText(/confirming the connection/)).toBeOnTheScreen();
        expect(button('Connect Instagram')).not.toBeOnTheScreen();
        expect(button('Check setup status')).not.toBeDisabled();
        const active = kind === 'port' ? next : ctx;
        active.readAttempt.mockResolvedValueOnce(
          status({ status: 'completed', resultChannelId: CHANNEL })
        );
        await press('Check setup status');
        expect(screen.getByText(/describes the attempt/)).toBeOnTheScreen();
        expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      }
    );

    it.each(SWAPS)(
      'keeps an opened attempt, and offers no second start, when the %s is replaced',
      async (kind) => {
        const ctx = fixture();
        ctx.startAttempt.mockResolvedValueOnce(started());
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        await press('Connect Instagram');
        const { props, next } = swapped(ctx, kind);
        await view.rerender(<SyntheticInstagramConnect {...props} />);
        expect(button('Connect Instagram')).not.toBeOnTheScreen();
        expect(button('Check setup status')).toBeOnTheScreen();
        expect(ctx.props.openSyntheticSetup).toHaveBeenCalledTimes(1);
        expect(next.startAttempt).not.toHaveBeenCalled();
        expect(next.props.openSyntheticSetup).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['disabled', (p: SyntheticInstagramConnectProps) => ({ ...p, enabled: false })],
      [
        'denied',
        (p: SyntheticInstagramConnectProps) => ({ ...p, scope: { ...p.scope, permissions: [] } }),
      ],
      [
        'unavailable',
        (p: SyntheticInstagramConnectProps) => ({
          ...p,
          port: { ...p.port, trustedSetupOrigin: 'http://app.example.test' },
        }),
      ],
    ] as const)(
      'keeps an unconfirmed start latched through a %s interval',
      async (_name, block) => {
        const ctx = fixture();
        ctx.startAttempt.mockRejectedValueOnce(offline());
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        await press('Connect Instagram');
        await view.rerender(<SyntheticInstagramConnect {...block(ctx.props)} />);
        expect(screen.queryByText(/could not confirm that setup started/)).not.toBeOnTheScreen();
        await view.rerender(<SyntheticInstagramConnect {...ctx.props} />);
        expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
        expect(screen.queryByRole('button')).not.toBeOnTheScreen();
        expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      }
    );

    it('turns an in-flight start unconfirmed when access is blocked, and stays so afterwards', async () => {
      const ctx = fixture();
      const pending = deferred<unknown>();
      ctx.startAttempt.mockReturnValueOnce(pending.promise);
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} enabled={false} />);
      await act(async () => pending.resolve(started()));
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} />);
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
    });

    it('clears the latch only through an explicit new attempt after an authoritative result', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheck(ctx, status({ status: 'cancelled' }));
      await press('Start another attempt');
      expect(button('Connect Instagram')).toBeOnTheScreen();
    });

    it('starts a fresh opening when the workspace or channel identity changes', async () => {
      const ctx = fixture();
      ctx.startAttempt.mockRejectedValueOnce(offline());
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          scope={{ ...ctx.props.scope, workspaceId: OTHER_WORKSPACE }}
        />
      );
      expect(button('Connect Instagram')).toBeOnTheScreen();
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          channel={{ channelId: CHANNEL, state: 'disconnected' }}
        />
      );
      expect(button('Reconnect Instagram')).toBeOnTheScreen();
    });
  });

  describe('refused and denied rendering', () => {
    it.each([
      [
        'a 403 from start',
        async (ctx: ReturnType<typeof fixture>) => {
          ctx.startAttempt.mockRejectedValueOnce(refusal(403));
          await press('Reconnect Instagram');
        },
      ],
      [
        'an already retired auth signal',
        async (ctx: ReturnType<typeof fixture>) => {
          ctx.controller.abort();
        },
      ],
    ] as const)(
      'shows only the denial after %s, with no channel or reconnect metadata',
      async (_name, act_) => {
        const ctx = fixture({ channel: { channelId: CHANNEL, state: 'reauthorization_required' } });
        if (_name === 'an already retired auth signal') await act_(ctx);
        await render(<SyntheticInstagramConnect {...ctx.props} />);
        if (_name !== 'an already retired auth signal') await act_(ctx);
        expect(screen.getByTestId('instagram-connect-refused')).toBeOnTheScreen();
        expect(screen.getByText(/no longer has access/)).toBeOnTheScreen();
        for (const leaked of [
          /Connect Instagram/,
          /Link your Instagram/,
          /Staged preview only/,
          /needs to be reconnected/,
          /same Instagram account/,
        ]) {
          expect(screen.queryByText(leaked)).not.toBeOnTheScreen();
        }
        expect(screen.queryByRole('header')).not.toBeOnTheScreen();
        expect(screen.queryByRole('button')).not.toBeOnTheScreen();
      }
    );
  });

  describe('setup link and reconnect result', () => {
    it('passes the canonical setup link, rebuilt from the validated workspace and ticket', async () => {
      const ctx = fixture();
      ctx.startAttempt.mockResolvedValueOnce(started(WORKSPACE.toUpperCase()));
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(ctx.props.openSyntheticSetup).toHaveBeenCalledTimes(1);
      expect(ctx.props.openSyntheticSetup).toHaveBeenCalledWith(setupUrl(WORKSPACE));
    });

    it.each([
      ['a tab', `${ORIGIN}/connect/instagram#workspaceId=${WORKSPACE}&ti\tcket=${TICKET}`],
      ['a newline', `${ORIGIN}/connect/instagram#workspaceId=${WORKSPACE}&ticket=${TICKET}\n`],
      ['whitespace', ` ${setupUrl()}`],
      ['a duplicate ticket', `${setupUrl()}&ticket=${TICKET}`],
      ['a duplicate workspaceId', `${setupUrl()}&workspaceId=${WORKSPACE}`],
      ['an unknown key', `${setupUrl()}&state=x`],
      ['an uppercase host', setupUrl().replace('app.example', 'APP.example')],
      ['an explicit default port', setupUrl().replace('.test/', '.test:443/')],
      ['a trailing slash', setupUrl().replace('/connect/instagram', '/connect/instagram/')],
      ['a percent-encoded path', setupUrl().replace('/connect/instagram', '/connect%2Finstagram')],
      ['another channel page', setupUrl().replace('/instagram', '/whatsapp')],
      ['a query', setupUrl().replace('#', '?x=1#')],
      ['no fragment', `${ORIGIN}/connect/instagram`],
    ])('refuses a setup link with %s and opens nothing', async (_name, url) => {
      const ctx = fixture();
      ctx.startAttempt.mockResolvedValueOnce({ ...started(), setupUrl: url });
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
      expect(screen.getByText(/could not confirm that setup started/)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    });

    /** Starts a reconnect, then reads one status for it. */
    async function reconnectAndRead(read: unknown, channelId = CHANNEL) {
      const ctx = fixture({ channel: { channelId, state: 'reauthorization_required' } });
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheckReconnect(ctx, read);
      return ctx;
    }

    it.each([
      ['another channel', CHANNEL.replace('81366ccb', '91366ccb')],
      ['no channel', null],
    ])('never shows a completed reconnect that reports %s', async (_name, resultChannelId) => {
      await reconnectAndRead(status({ status: 'completed', resultChannelId }));
      expect(screen.getByText(/could not be trusted/)).toBeOnTheScreen();
      expect(screen.queryByText(/describes the attempt/)).not.toBeOnTheScreen();
      expect(button('Check setup status')).toBeOnTheScreen();
      expect(button('Start another attempt')).not.toBeOnTheScreen();
    });

    it('never shows a non-completed reconnect that reports another channel', async () => {
      await reconnectAndRead(
        status({
          status: 'calling_provider',
          resultChannelId: CHANNEL.replace('81366ccb', '91366ccb'),
        })
      );
      expect(screen.getByText(/could not be trusted/)).toBeOnTheScreen();
    });

    it('shows a completed reconnect that reports exactly the requested channel', async () => {
      await reconnectAndRead(
        status({ status: 'completed', resultChannelId: CHANNEL.toUpperCase() })
      );
      expect(screen.getByText(/describes the attempt/)).toBeOnTheScreen();
      expect(screen.queryByText(/could not be trusted/)).not.toBeOnTheScreen();
    });

    it('holds the requested channel fixed even if the channel state flips mid-attempt', async () => {
      const ctx = fixture({ channel: { channelId: CHANNEL, state: 'reauthorization_required' } });
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      ctx.startAttempt.mockResolvedValueOnce(started());
      await press('Reconnect Instagram');
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          channel={{ channelId: CHANNEL, state: 'error' }}
        />
      );
      ctx.readAttempt.mockResolvedValueOnce(
        status({ status: 'completed', resultChannelId: CHANNEL.replace('81366ccb', '91366ccb') })
      );
      await press('Check setup status');
      expect(screen.getByText(/could not be trusted/)).toBeOnTheScreen();
    });

    it('does not bind a plain connect to any particular result channel', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheck(ctx, status({ status: 'completed', resultChannelId: CHANNEL }));
      expect(screen.getByText(/describes the attempt/)).toBeOnTheScreen();
    });
  });

  describe('retained callbacks', () => {
    /** Moves the card to another workspace and back, which is a new mount each time. */
    async function roundTrip(
      view: Awaited<ReturnType<typeof render>>,
      ctx: ReturnType<typeof fixture>
    ) {
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          scope={{ ...ctx.props.scope, workspaceId: OTHER_WORKSPACE }}
        />
      );
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} />);
    }

    it('never starts from a retained Start after unmount', async () => {
      const ctx = fixture();
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = retainPress('Connect Instagram');
      await view.unmount();
      await callRetained(retained);
      expect(ctx.startAttempt).not.toHaveBeenCalled();
      expect(ctx.props.openSyntheticSetup).not.toHaveBeenCalled();
    });

    it('never starts from a retained Start after A → B → A, and leaves the new A usable once', async () => {
      const ctx = fixture();
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = retainPress('Connect Instagram');
      await roundTrip(view, ctx);
      await callRetained(retained);
      expect(ctx.startAttempt).not.toHaveBeenCalled();
      expect(button('Connect Instagram')).toBeOnTheScreen();
      ctx.startAttempt.mockResolvedValueOnce(started());
      await press('Connect Instagram');
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      await callRetained(retained);
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
    });

    it('does not start twice from a retained Start once the attempt is open', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = retainPress('Connect Instagram');
      ctx.startAttempt.mockResolvedValueOnce(started());
      await press('Connect Instagram');
      await callRetained(retained);
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      expect(ctx.props.openSyntheticSetup).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['disabled', (p: SyntheticInstagramConnectProps) => ({ ...p, enabled: false })],
      [
        'denied',
        (p: SyntheticInstagramConnectProps) => ({ ...p, scope: { ...p.scope, permissions: [] } }),
      ],
    ] as const)('never starts from a retained Start while %s', async (_name, block) => {
      const ctx = fixture();
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = retainPress('Connect Instagram');
      await view.rerender(<SyntheticInstagramConnect {...block(ctx.props)} />);
      await callRetained(retained);
      expect(ctx.startAttempt).not.toHaveBeenCalled();
    });

    it('never starts from a retained Start after the auth signal is retired', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = retainPress('Connect Instagram');
      await act(async () => ctx.controller.abort());
      await callRetained(retained);
      expect(ctx.startAttempt).not.toHaveBeenCalled();
    });

    it.each(['unmount', 'round trip'] as const)(
      'never reads from a retained Check after %s',
      async (how) => {
        const ctx = fixture();
        ctx.startAttempt.mockResolvedValueOnce(started());
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        await press('Connect Instagram');
        const retained = retainPress('Check setup status');
        if (how === 'unmount') await view.unmount();
        else await roundTrip(view, ctx);
        await callRetained(retained);
        expect(ctx.readAttempt).not.toHaveBeenCalled();
      }
    );

    it('never reads a newer attempt from a Check rendered for an earlier one', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      ctx.startAttempt.mockResolvedValueOnce(started());
      ctx.readAttempt.mockResolvedValueOnce(status({ status: 'cancelled' }));
      await press('Connect Instagram');
      const oldCheck = retainPress('Check setup status');
      await press('Check setup status');
      await press('Start another attempt');
      ctx.startAttempt.mockResolvedValueOnce({ ...started(), attemptId: SECOND_ATTEMPT });
      await press('Connect Instagram');
      await callRetained(oldCheck);
      expect(ctx.readAttempt).toHaveBeenCalledTimes(1);
    });

    /** Reaches a finished attempt and keeps its Start another attempt handler. */
    async function finishedAttempt(ctx: ReturnType<typeof fixture>, result = 'cancelled') {
      await startAndCheck(ctx, status({ status: result }));
      return retainPress('Start another attempt');
    }

    it.each(['unmount', 'round trip'] as const)(
      'stays inert, as a defensive guard, from a retained Start another attempt after %s',
      async (how) => {
        const ctx = fixture();
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        const retained = await finishedAttempt(ctx);
        if (how === 'unmount') {
          await view.unmount();
          await callRetained(retained);
          expect(screen.queryByRole('button')).not.toBeOnTheScreen();
          return;
        }
        await roundTrip(view, ctx);
        ctx.startAttempt.mockResolvedValueOnce(started());
        await press('Connect Instagram');
        await callRetained(retained);
        expect(button('Check setup status')).toBeOnTheScreen();
        expect(button('Connect Instagram')).not.toBeOnTheScreen();
      }
    );

    it.each(['open', 'calling_provider', 'unknown'])(
      'cannot reset a newer %s result from an older Start another attempt',
      async (newer) => {
        const ctx = fixture();
        await render(<SyntheticInstagramConnect {...ctx.props} />);
        const retained = await finishedAttempt(ctx);
        ctx.readAttempt.mockResolvedValueOnce(status({ status: newer }));
        await press('Check setup status');
        await callRetained(retained);
        expect(button('Check setup status')).toBeOnTheScreen();
        expect(button('Connect Instagram')).not.toBeOnTheScreen();
        expect(button('Start another attempt')).not.toBeOnTheScreen();
      }
    );

    it('cannot reset a new attempt, open or later read, from an older Start another attempt', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = await finishedAttempt(ctx);
      await press('Start another attempt');
      ctx.startAttempt.mockResolvedValueOnce({ ...started(), attemptId: SECOND_ATTEMPT });
      await press('Connect Instagram');
      await callRetained(retained);
      expect(button('Check setup status')).toBeOnTheScreen();
      expect(button('Connect Instagram')).not.toBeOnTheScreen();
      ctx.readAttempt.mockResolvedValueOnce(status({ attemptId: SECOND_ATTEMPT, status: 'open' }));
      await press('Check setup status');
      await callRetained(retained);
      expect(screen.getByText(/Waiting for you to finish/)).toBeOnTheScreen();
      expect(button('Connect Instagram')).not.toBeOnTheScreen();
    });

    it('cannot reset a newer attempt whose own result is also restartable', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const older = await finishedAttempt(ctx, 'expired');
      await press('Start another attempt');
      ctx.startAttempt.mockResolvedValueOnce({ ...started(), attemptId: SECOND_ATTEMPT });
      ctx.readAttempt.mockResolvedValueOnce(
        status({ attemptId: SECOND_ATTEMPT, status: 'expired' })
      );
      await press('Connect Instagram');
      await press('Check setup status');
      expect(button('Start another attempt')).toBeOnTheScreen();
      await callRetained(older);
      expect(button('Start another attempt')).toBeOnTheScreen();
      expect(button('Connect Instagram')).not.toBeOnTheScreen();
    });

    it('cannot reset from a result that a later read of the same attempt has replaced', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const earlier = await finishedAttempt(ctx, 'failed');
      ctx.readAttempt.mockResolvedValueOnce(status({ status: 'failed' }));
      await press('Check setup status');
      await callRetained(earlier);
      expect(button('Start another attempt')).toBeOnTheScreen();
      expect(button('Connect Instagram')).not.toBeOnTheScreen();
      await press('Start another attempt');
      expect(button('Connect Instagram')).toBeOnTheScreen();
    });

    it('never starts from the retained initial Start after a terminal result and Start another attempt', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const initial = retainPress('Connect Instagram');
      await startAndCheck(ctx, status({ status: 'cancelled' }));
      await press('Start another attempt');
      expect(button('Connect Instagram')).toBeOnTheScreen();
      await callRetained(initial);
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      expect(button('Connect Instagram')).toBeOnTheScreen();
      ctx.startAttempt.mockResolvedValueOnce({ ...started(), attemptId: SECOND_ATTEMPT });
      await press('Connect Instagram');
      expect(ctx.startAttempt).toHaveBeenCalledTimes(2);
      await callRetained(initial);
      expect(ctx.startAttempt).toHaveBeenCalledTimes(2);
    });

    it('never starts from the retained initial Start after a second restart either', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const initial = retainPress('Connect Instagram');
      await startAndCheck(ctx, status({ status: 'expired' }));
      await press('Start another attempt');
      const second = retainPress('Connect Instagram');
      await callRetained(second);
      await callRetained(initial);
      expect(ctx.startAttempt).toHaveBeenCalledTimes(2);
    });

    it.each(SWAPS)(
      'never starts from a Start rendered before the %s was replaced',
      async (kind) => {
        const ctx = fixture();
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        const old = retainPress('Connect Instagram');
        const { props, next } = swapped(ctx, kind);
        await view.rerender(<SyntheticInstagramConnect {...props} />);
        await callRetained(old);
        expect(ctx.startAttempt).not.toHaveBeenCalled();
        expect(next.startAttempt).not.toHaveBeenCalled();
        const active = kind === 'port' ? next : ctx;
        active.startAttempt.mockResolvedValueOnce(started());
        await press('Connect Instagram');
        expect(active.startAttempt).toHaveBeenCalledTimes(1);
        await callRetained(old);
        expect(active.startAttempt).toHaveBeenCalledTimes(1);
      }
    );

    it.each(SWAPS)(
      'never restores a replaced %s and lets the old Start borrow it',
      async (kind) => {
        const ctx = fixture();
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        const old = retainPress('Connect Instagram');
        const { props } = swapped(ctx, kind);
        await view.rerender(<SyntheticInstagramConnect {...props} />);
        await view.rerender(<SyntheticInstagramConnect {...ctx.props} />);
        await callRetained(old);
        expect(ctx.startAttempt).not.toHaveBeenCalled();
        ctx.startAttempt.mockResolvedValueOnce(started());
        await press('Connect Instagram');
        expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
      }
    );

    it.each([
      ['disabled then enabled', (p: SyntheticInstagramConnectProps) => ({ ...p, enabled: false })],
      [
        'denied then permitted',
        (p: SyntheticInstagramConnectProps) => ({ ...p, scope: { ...p.scope, permissions: [] } }),
      ],
      [
        'unavailable then available',
        (p: SyntheticInstagramConnectProps) => ({
          ...p,
          port: { ...p.port, trustedSetupOrigin: 'http://app.example.test' },
        }),
      ],
    ] as const)('never lets a Start rendered before being %s dispatch', async (_name, block) => {
      const ctx = fixture();
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      const old = retainPress('Connect Instagram');
      await view.rerender(<SyntheticInstagramConnect {...block(ctx.props)} />);
      await callRetained(old);
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} />);
      await callRetained(old);
      expect(ctx.startAttempt).not.toHaveBeenCalled();
      ctx.startAttempt.mockResolvedValueOnce(started());
      await press('Connect Instagram');
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
    });

    it('never starts from a Start rendered before the channel changed state', async () => {
      const ctx = fixture({ channel: { channelId: CHANNEL, state: 'reauthorization_required' } });
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      const old = retainPress('Reconnect Instagram');
      await view.rerender(
        <SyntheticInstagramConnect
          {...ctx.props}
          channel={{ channelId: CHANNEL, state: 'error' }}
        />
      );
      await callRetained(old);
      expect(ctx.startAttempt).not.toHaveBeenCalled();
      await press('Reconnect Instagram');
      expect(ctx.startAttempt).toHaveBeenCalledTimes(1);
    });

    it.each(SWAPS)('never reads from a Check rendered before the %s was replaced', async (kind) => {
      const ctx = fixture();
      ctx.startAttempt.mockResolvedValueOnce(started());
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      await press('Connect Instagram');
      const old = retainPress('Check setup status');
      const { props, next } = swapped(ctx, kind);
      await view.rerender(<SyntheticInstagramConnect {...props} />);
      await callRetained(old);
      expect(ctx.readAttempt).not.toHaveBeenCalled();
      expect(next.readAttempt).not.toHaveBeenCalled();
      const active = kind === 'port' ? next : ctx;
      active.readAttempt.mockResolvedValueOnce(status({ status: 'open' }));
      await press('Check setup status');
      expect(active.readAttempt).toHaveBeenCalledTimes(1);
    });

    it.each(SWAPS)(
      'never resets from a Start another attempt rendered before the %s was replaced',
      async (kind) => {
        const ctx = fixture();
        const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
        const old = await finishedAttempt(ctx);
        const { props } = swapped(ctx, kind);
        await view.rerender(<SyntheticInstagramConnect {...props} />);
        await callRetained(old);
        expect(button('Connect Instagram')).not.toBeOnTheScreen();
        expect(button('Start another attempt')).toBeOnTheScreen();
        await press('Start another attempt');
        expect(button('Connect Instagram')).toBeOnTheScreen();
      }
    );

    it('cannot reset the same attempt twice from one retained Start another attempt', async () => {
      const ctx = fixture();
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = await finishedAttempt(ctx);
      await callRetained(retained);
      expect(button('Connect Instagram')).toBeOnTheScreen();
      ctx.startAttempt.mockResolvedValueOnce(started());
      await press('Connect Instagram');
      await callRetained(retained);
      expect(ctx.startAttempt).toHaveBeenCalledTimes(2);
      expect(button('Check setup status')).toBeOnTheScreen();
    });

    it('revalidates blocked, auth and in-flight proof before a retained Start another attempt acts', async () => {
      const ctx = fixture();
      const view = await render(<SyntheticInstagramConnect {...ctx.props} />);
      const retained = await finishedAttempt(ctx);
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} enabled={false} />);
      await callRetained(retained);
      await view.rerender(<SyntheticInstagramConnect {...ctx.props} />);
      expect(button('Start another attempt')).toBeOnTheScreen();
      expect(button('Connect Instagram')).not.toBeOnTheScreen();
      const pending = deferred<unknown>();
      ctx.readAttempt.mockReturnValueOnce(pending.promise);
      await press('Check setup status');
      await callRetained(retained);
      expect(button('Check setup status')).toBeDisabled();
      await act(async () => pending.resolve(status({ status: 'cancelled' })));
      expect(button('Start another attempt')).toBeOnTheScreen();
      await act(async () => ctx.controller.abort());
      await callRetained(retained);
      expect(screen.getByTestId('instagram-connect-refused')).toBeOnTheScreen();
    });

    it('will not reset an attempt that is no longer restartable', async () => {
      const ctx = fixture({ channel: { channelId: CHANNEL, state: 'reauthorization_required' } });
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      await startAndCheckReconnect(ctx, status({ status: 'cancelled' }));
      const retained = retainPress('Start another attempt');
      ctx.readAttempt.mockResolvedValueOnce(
        status({ status: 'completed', resultChannelId: CHANNEL })
      );
      await press('Check setup status');
      expect(button('Start another attempt')).not.toBeOnTheScreen();
      await callRetained(retained);
      expect(button('Reconnect Instagram')).not.toBeOnTheScreen();
      expect(screen.getByText(/describes the attempt/)).toBeOnTheScreen();
    });
  });

  describe('responsive layout', () => {
    it.each([
      [1024, 'instagram-connect-wide'],
      [390, 'instagram-connect-compact'],
    ])('offers the same actions at width %i', async (width, testID) => {
      setWindowWidth(width);
      const ctx = fixture({ channel: { channelId: CHANNEL, state: 'disconnected' } });
      ctx.startAttempt.mockResolvedValueOnce(started());
      await render(<SyntheticInstagramConnect {...ctx.props} />);
      expect(screen.getByTestId(testID)).toBeOnTheScreen();
      expect(screen.getByRole('header', { name: 'Connect Instagram' })).toBeOnTheScreen();
      await press('Reconnect Instagram');
      expect(button('Check setup status')).toBeOnTheScreen();
    });
  });
});

/** Starts a reconnect and reads its status, for tests that begin from a reconnectable channel. */
async function startAndCheckReconnect(ctx: ReturnType<typeof fixture>, read: unknown) {
  ctx.startAttempt.mockResolvedValueOnce(started());
  ctx.readAttempt.mockResolvedValueOnce(read);
  await press('Reconnect Instagram');
  await press('Check setup status');
}
