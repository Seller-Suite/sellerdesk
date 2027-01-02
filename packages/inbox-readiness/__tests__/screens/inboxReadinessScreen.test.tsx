import { ApiError } from '@repo/api-client';
import type { ReceiptHealth } from '@repo/contracts';
import { useIsWideLayout } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ReadinessRetiredError } from '../../src/utils';
import { PROVIDER_VERIFICATION_NOTES, READINESS_STRINGS, STATE_LABELS } from '../../src/constants';
import {
  InboxReadinessScreen,
  type InboxReadinessScreenProps,
} from '../../src/screens/inboxReadinessScreen';
import {
  ADMIN_SCOPE,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
  buildChecks,
  buildHealth,
  buildUnhealthy,
} from '../utils/healthFixtures';

jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return { ...actual, useIsWideLayout: jest.fn(() => false) };
});

const mockedUseIsWideLayout = jest.mocked(useIsWideLayout);

/** Matches text that contains the given words, since the text matcher compares whole strings. */
function textMatching(words: string) {
  return new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

/** A promise the test settles by hand, to hold a read in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The data every cached query still holds; a refused visit must hold none. */
function retainedData(client: QueryClient) {
  return client
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.data !== undefined);
}

const refusal = (status = 403) => new ApiError(status, 'forbidden', 'Not allowed');

type Props = Partial<InboxReadinessScreenProps>;

/** Mounts the screen in a query client the test can inspect, with props it can change later. */
async function mount(initial: Props = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const defaults: InboxReadinessScreenProps = {
    scope: ADMIN_SCOPE,
    ready: true,
    online: true,
    load: async () => buildHealth(),
  };
  const tree = (props: Props) => (
    <QueryClientProvider client={client}>
      <InboxReadinessScreen {...defaults} {...props} />
    </QueryClientProvider>
  );
  const view = await render(tree(initial));
  return {
    client,
    rerender: (props: Props) => view.rerender(tree({ ...initial, ...props })),
    unmount: () => view.unmount(),
  };
}

describe('InboxReadinessScreen', () => {
  beforeEach(() => {
    mockedUseIsWideLayout.mockReturnValue(false);
  });

  describe('verdict', () => {
    it('says local checks passed and that Meta is unverified, never that it is ready', async () => {
      await mount();
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(screen.queryByText('Ready to receive messages')).toBeNull();
      expect(screen.getByTestId('readiness-provider-note')).toHaveTextContent(
        textMatching(PROVIDER_VERIFICATION_NOTES.unverified)
      );
      expect(screen.getByTestId('check-providerPermissions')).toHaveTextContent(
        textMatching(STATE_LABELS.not_checked)
      );
      expect(screen.getByText(READINESS_STRINGS.notCheckedNote)).toBeTruthy();
    });

    it('says ready only for a snapshot whose Meta checks were all verified', async () => {
      const verified = buildHealth({
        overall: 'ready',
        providerVerification: 'verified',
        checks: buildChecks({ providerPermissions: 'ok', appReview: 'ok' }),
      });
      await mount({ load: async () => verified });
      expect(await screen.findByText('Ready to receive messages')).toBeTruthy();
      expect(screen.getByTestId('readiness-provider-note')).toHaveTextContent(
        textMatching(PROVIDER_VERIFICATION_NOTES.verified)
      );
      expect(screen.queryByText(READINESS_STRINGS.notCheckedNote)).toBeNull();
    });

    it('describes a partly verified Meta side and a failing local check', async () => {
      const partial = buildHealth({
        providerVerification: 'partial',
        checks: buildChecks({ providerPermissions: 'ok' }),
      });
      await mount({ load: async () => partial });
      expect(await screen.findByTestId('readiness-provider-note')).toHaveTextContent(
        textMatching(PROVIDER_VERIFICATION_NOTES.partial)
      );
    });

    it('shows dead receipts by type and reason only, with counts, age and channel states', async () => {
      await mount({ load: async () => buildUnhealthy() });
      expect(await screen.findByTestId('readiness-overall')).toHaveTextContent(
        textMatching('Needs attention')
      );
      expect(screen.getByText('Showing 2 of 2')).toBeTruthy();
      const rows = screen.getAllByTestId('dead-receipt');
      expect(rows[0]).toHaveTextContent(textMatching('Waiting for a message that never arrived'));
      expect(rows[1]).toHaveTextContent(textMatching('Other failure'));
      expect(screen.getByTestId('receipt-dead')).toHaveTextContent(/Dead.*2/);
      expect(screen.getByTestId('receipt-oldest')).toHaveTextContent(/1 h/);
      expect(screen.getByTestId('channel-reauthorization_required')).toBeTruthy();
      expect(screen.queryByTestId('channel-error')).toBeNull();
    });

    it('says so when no channel is connected', async () => {
      const empty = buildHealth({
        channels: {
          total: 0,
          byStatus: {
            connecting: 0,
            connected: 0,
            reauthorization_required: 0,
            disconnected: 0,
            error: 0,
          },
        },
      });
      await mount({ load: async () => empty });
      expect(await screen.findByText(READINESS_STRINGS.noChannels)).toBeTruthy();
    });

    it('lays out side by side on wide screens and stacked on narrow ones', async () => {
      mockedUseIsWideLayout.mockReturnValue(true);
      const wide = await mount();
      expect((await screen.findByTestId('readiness-body')).props.className).toContain('flex-row');
      await wide.unmount();
      mockedUseIsWideLayout.mockReturnValue(false);
      await mount();
      expect((await screen.findByTestId('readiness-body')).props.className).not.toContain(
        'flex-row'
      );
    });
  });

  describe('receipt breakdown', () => {
    it('discloses exact closed categories and real zero counts without another read or provider claims', async () => {
      const base = buildUnhealthy();
      const load = jest.fn(async () => ({
        ...base,
        receipts: {
          ...base.receipts,
          bySource: { whatsapp: 4, instagram: 3 },
          byEventType: { inbound_message: 4, echo_message: 1, message_status: 2 },
          failedByError: { ...base.receipts.failedByError, identity_held: 1 },
          deadByError: { ...base.receipts.deadByError, status_held: 1, other: 1 },
        },
      }));
      await mount({ load });
      expect(await screen.findByText(READINESS_STRINGS.breakdownScope)).toBeTruthy();
      expect(screen.queryByTestId('receipt-breakdown-details')).toBeNull();
      const show = screen.getByRole('button', { name: READINESS_STRINGS.breakdownShow });
      expect(show.props.accessibilityState.expanded).toBe(false);
      await fireEvent.press(show);
      expect(
        screen.getByRole('button', { name: READINESS_STRINGS.breakdownHide }).props
          .accessibilityState.expanded
      ).toBe(true);
      expect(screen.getByLabelText('By source, WhatsApp: 4')).toBeTruthy();
      expect(screen.getByLabelText('By source, Instagram: 3')).toBeTruthy();
      expect(screen.getByLabelText('By event type, Customer message: 4')).toBeTruthy();
      expect(screen.getByLabelText('By event type, Message sent from the phone: 1')).toBeTruthy();
      expect(screen.getByLabelText('By event type, Delivery update: 2')).toBeTruthy();
      expect(
        screen.getByLabelText('Retrying by recorded reason, Waiting for customer identity: 1')
      ).toBeTruthy();
      expect(
        screen.getByLabelText('Retrying by recorded reason, Processing lease expired: 0')
      ).toBeTruthy();
      expect(
        screen.getByLabelText('Parked by recorded reason, Waiting for message match: 1')
      ).toBeTruthy();
      expect(
        screen.getByLabelText('Parked by recorded reason, Other recorded reason: 1')
      ).toBeTruthy();
      expect(screen.getAllByTestId(/^receipt-breakdown-(source|event|retry|parked)-/)).toHaveLength(
        15
      );
      expect(screen.getByText(READINESS_STRINGS.breakdownZero)).toBeTruthy();
      expect(load).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByRole('button', { name: READINESS_STRINGS.breakdownHide }));
      expect(screen.queryByTestId('receipt-breakdown-details')).toBeNull();
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('hides expanded counts while a fresh read is held, discards them on scope loss, and requires fresh disclosure', async () => {
      const held = deferred<ReceiptHealth>();
      const next = deferred<ReceiptHealth>();
      const load = jest
        .fn<Promise<ReceiptHealth>, []>()
        .mockResolvedValueOnce(buildHealth())
        .mockReturnValueOnce(held.promise)
        .mockReturnValueOnce(next.promise);
      const view = await mount({ load });
      await fireEvent.press(
        await screen.findByRole('button', { name: READINESS_STRINGS.breakdownShow })
      );
      expect(screen.getByLabelText('By source, WhatsApp: 12')).toBeTruthy();
      await fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
      // The loader can start before TanStack's batched observer notification commits.
      // Wait for the actual busy render while the second promise is STILL held.
      await waitFor(() => {
        expect(load).toHaveBeenCalledTimes(2);
        expect(
          screen.getByRole('button', { name: READINESS_STRINGS.refreshLabel }).props
            .accessibilityState.busy
        ).toBe(true);
        expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
      });
      await view.rerender({ online: false });
      expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
      await view.rerender({ online: true, connectionEpoch: 1 });
      await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
      await act(async () => held.resolve(buildUnhealthy()));
      expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
      await act(async () => next.resolve(buildHealth()));
      await fireEvent.press(
        await screen.findByRole('button', { name: READINESS_STRINGS.breakdownShow })
      );
      expect(screen.getByLabelText('By source, WhatsApp: 12')).toBeTruthy();
      expect(load).toHaveBeenCalledTimes(3);
      await view.rerender({ available: false });
      expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
    });

    it('does not expose the breakdown after a malformed count or access refusal', async () => {
      const base = buildHealth();
      const load = jest
        .fn<Promise<ReceiptHealth>, []>()
        .mockResolvedValueOnce({
          ...base,
          receipts: { ...base.receipts, bySource: { whatsapp: -1, instagram: 0 } },
        })
        .mockRejectedValueOnce(refusal());
      await mount({ load });
      expect(await screen.findByText(READINESS_STRINGS.unknownBody)).toBeTruthy();
      expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
      await fireEvent.press(screen.getByText(READINESS_STRINGS.retryLabel));
      expect(await screen.findByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
      expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
    });
  });

  describe('readiness and permission gates', () => {
    it('reads nothing until the app session and workspace are ready, then reads once', async () => {
      const load = jest.fn(async () => buildHealth());
      const view = await mount({ load, ready: false });
      expect(screen.getByTestId('readiness-loading')).toBeTruthy();
      expect(load).not.toHaveBeenCalled();
      await view.rerender({ load, ready: true });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(load).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no permission', { ...ADMIN_SCOPE, role: 'agent', permissions: ['inbox.read'] as const }],
      ['no session', { ...ADMIN_SCOPE, sessionId: '' }],
      ['no workspace', { ...ADMIN_SCOPE, workspaceId: '' }],
      ['no user', { ...ADMIN_SCOPE, userId: '' }],
    ])('requests nothing with %s and shows the access message', async (_label, scope) => {
      const load = jest.fn(async () => buildHealth());
      await mount({ scope, load });
      expect(screen.getByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
      expect(load).not.toHaveBeenCalled();
    });
  });

  describe('refusal latch', () => {
    it('shows only the access message after a refused read, drops the cache, and tells the app once', async () => {
      const onAccessLost = jest.fn();
      const load = jest.fn(async () => {
        throw refusal();
      });
      const view = await mount({ load, onAccessLost });
      expect(await screen.findByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
      expect(screen.queryByText(READINESS_STRINGS.retryLabel)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(retainedData(view.client)).toHaveLength(0));
      await view.rerender({ load, onAccessLost });
      expect(load).toHaveBeenCalledTimes(1);
      expect(onAccessLost).toHaveBeenCalledTimes(1);
    });

    it.each([401, 404])('treats a %i the same way', async (status) => {
      const onAccessLost = jest.fn();
      await mount({
        load: async () => {
          throw refusal(status);
        },
        onAccessLost,
      });
      await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('readiness-body')).toBeNull();
    });

    it('latches a refusal that arrives late in the same visit and removes the snapshot already shown', async () => {
      const onAccessLost = jest.fn();
      const load = jest
        .fn<Promise<ReceiptHealth>, []>()
        .mockResolvedValueOnce(buildHealth())
        .mockRejectedValue(refusal());
      const view = await mount({ load, onAccessLost });
      await screen.findByText('Local checks passed');
      fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
      expect(await screen.findByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
      expect(screen.queryByText('Local checks passed')).toBeNull();
      expect(screen.queryByText(READINESS_STRINGS.refreshLabel)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(retainedData(view.client)).toHaveLength(0));
    });

    it('does not notify the app, or keep anything, for a refusal that lands after the visit ended', async () => {
      const onAccessLost = jest.fn();
      const slow = deferred<ReceiptHealth>();
      const load = jest
        .fn<Promise<ReceiptHealth>, []>()
        .mockResolvedValueOnce(buildHealth())
        .mockReturnValueOnce(slow.promise);
      const view = await mount({ load, onAccessLost });
      await screen.findByText('Local checks passed');
      fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      await view.unmount();
      await act(async () => {
        slow.reject(refusal());
        await slow.promise.catch(() => undefined);
      });
      expect(onAccessLost).not.toHaveBeenCalled();
      expect(view.client.getQueryCache().getAll()).toHaveLength(0);
    });

    it('starts a fresh visit, with no carried refusal, when the session changes', async () => {
      const onAccessLost = jest.fn();
      const load = jest
        .fn<Promise<ReceiptHealth>, []>()
        .mockRejectedValueOnce(refusal())
        .mockResolvedValue(buildHealth());
      const view = await mount({ load, onAccessLost });
      await screen.findByText(READINESS_STRINGS.forbiddenTitle);
      await view.rerender({
        load,
        onAccessLost,
        scope: { ...ADMIN_SCOPE, sessionId: 'session-2' },
      });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
    });
  });

  describe('coherent visit', () => {
    it.each([
      ['the session', { sessionId: 'session-2' }],
      ['the client', { clientRevision: 1 }],
      ['the role', { role: 'owner' }],
      ['the permissions', { permissions: ['channels.manage'] as const }],
      ['the workspace', { workspaceId: OTHER_WORKSPACE_ID }],
      ['the user', { userId: 'user-2' }],
    ])('reads again, under a new visit, when %s changes', async (_label, patch) => {
      const load = jest.fn(async () => buildHealth());
      const view = await mount({ load });
      await screen.findByText('Local checks passed');
      const next = { ...ADMIN_SCOPE, ...patch };
      const load2 = jest.fn(async () => buildHealth({ workspaceId: next.workspaceId }));
      await view.rerender({ load: load2, scope: next });
      await waitFor(() => expect(load2).toHaveBeenCalledTimes(1));
    });

    it('keeps the visit when only the order of the permissions changes', async () => {
      const load = jest.fn(async () => buildHealth());
      const scope = { ...ADMIN_SCOPE, permissions: ['inbox.read', 'channels.manage'] as const };
      const view = await mount({ load, scope });
      await screen.findByText('Local checks passed');
      await view.rerender({
        load,
        scope: { ...scope, permissions: ['channels.manage', 'inbox.read'] },
      });
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('never shows a snapshot that finishes late for a visit that has since changed', async () => {
      const oldRead = deferred<ReceiptHealth>();
      const first = jest.fn(() => oldRead.promise);
      const second = jest.fn(async () =>
        buildHealth({ workspaceId: OTHER_WORKSPACE_ID, overall: 'local_checks_passed' })
      );
      const nextScope = { ...ADMIN_SCOPE, workspaceId: OTHER_WORKSPACE_ID };
      const view = await mount({ load: first });
      await view.rerender({ load: second, scope: nextScope });
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
      await act(async () => {
        oldRead.resolve(buildUnhealthy());
        await oldRead.promise;
      });
      expect(screen.queryByText('Needs attention')).toBeNull();
      expect(screen.getByText('Local checks passed')).toBeTruthy();
    });

    it('rejects a snapshot for another workspace instead of showing it, without losing access', async () => {
      const onAccessLost = jest.fn();
      await mount({
        load: async () => buildHealth({ workspaceId: OTHER_WORKSPACE_ID }),
        onAccessLost,
      });
      expect(await screen.findByText(READINESS_STRINGS.mismatchBody)).toBeTruthy();
      expect(screen.queryByText('Ready to receive messages')).toBeNull();
      expect(screen.queryByTestId('readiness-body')).toBeNull();
      expect(screen.getByText(READINESS_STRINGS.retryLabel)).toBeTruthy();
      expect(onAccessLost).not.toHaveBeenCalled();
    });

    it('rejects the api-client mismatch the same way', async () => {
      await mount({
        load: async () => {
          throw new ApiError(502, 'response_workspace_mismatch', 'x');
        },
      });
      expect(await screen.findByText(READINESS_STRINGS.mismatchBody)).toBeTruthy();
    });
  });

  describe('retry and refresh', () => {
    it('refreshes by reading again and sends nothing else', async () => {
      const load = jest.fn(async () => buildHealth());
      await mount({ load });
      await screen.findByText('Local checks passed');
      fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    });

    it('offers a retry after a network failure and recovers', async () => {
      const load = jest
        .fn<Promise<ReceiptHealth>, []>()
        .mockRejectedValueOnce(new TypeError('Network request failed'))
        .mockResolvedValue(buildHealth());
      await mount({ load });
      expect(await screen.findByText(READINESS_STRINGS.networkBody)).toBeTruthy();
      fireEvent.press(screen.getByText(READINESS_STRINGS.retryLabel));
      expect(await screen.findByText('Local checks passed')).toBeTruthy();
    });

    it('hides the earlier snapshot when a refresh fails, so no stale numbers sit beside an error', async () => {
      const load = jest
        .fn<Promise<ReceiptHealth>, []>()
        .mockResolvedValueOnce(buildHealth())
        .mockRejectedValueOnce(new TypeError('Network request failed'))
        .mockResolvedValue(buildHealth());
      await mount({ load });
      await screen.findByText('Local checks passed');
      fireEvent.press(screen.getByText(READINESS_STRINGS.refreshLabel));
      expect(await screen.findByText(READINESS_STRINGS.networkBody)).toBeTruthy();
      expect(screen.queryByText('Local checks passed')).toBeNull();
      expect(screen.queryByTestId('readiness-body')).toBeNull();
    });

    it('shows a server failure with a retry that does not claim lost access', async () => {
      const onAccessLost = jest.fn();
      await mount({
        load: async () => {
          throw new ApiError(500, 'internal_error', 'canary detail');
        },
        onAccessLost,
      });
      expect(await screen.findByText(READINESS_STRINGS.unknownBody)).toBeTruthy();
      expect(screen.queryByText(/canary/)).toBeNull();
      expect(onAccessLost).not.toHaveBeenCalled();
    });

    it('keeps nothing in the cache once the screen closes', async () => {
      const view = await mount();
      await screen.findByText('Local checks passed');
      await view.unmount();
      expect(view.client.getQueryCache().getAll()).toHaveLength(0);
    });
  });
});

describe('retiring reads when readiness is lost', () => {
  const STALE_TEXT = 'Needs attention';

  it('drops a read still running when readiness goes false and recovers without showing it', async () => {
    const stale = deferred<ReceiptHealth>();
    const fresh = deferred<ReceiptHealth>();
    const signals: (AbortSignal | undefined)[] = [];
    const load = jest.fn((signal?: AbortSignal): Promise<ReceiptHealth> => {
      signals.push(signal);
      return (signals.length === 1 ? stale : fresh).promise;
    });
    const view = await mount({ load });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await view.rerender({ load, ready: false });
    expect(screen.getByTestId('readiness-loading')).toBeTruthy();
    expect(signals[0]?.aborted).toBe(true);
    expect(retainedData(view.client)).toHaveLength(0);

    await view.rerender({ load, ready: true });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => {
      stale.resolve(buildUnhealthy());
      await stale.promise;
    });
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(retainedData(view.client)).toHaveLength(0);
    await act(async () => {
      fresh.resolve(buildHealth());
      await fresh.promise;
    });
    expect(await screen.findByText('Local checks passed')).toBeTruthy();
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
  });

  it('purges a loaded snapshot when readiness goes false and shows none while recovering', async () => {
    const recovery = deferred<ReceiptHealth>();
    const load = jest
      .fn<Promise<ReceiptHealth>, [AbortSignal?]>()
      .mockResolvedValueOnce(buildUnhealthy())
      .mockReturnValueOnce(recovery.promise);
    const view = await mount({ load });
    expect(await screen.findByTestId('readiness-overall')).toHaveTextContent(
      textMatching(STALE_TEXT)
    );
    await view.rerender({ load, ready: false });
    expect(retainedData(view.client)).toHaveLength(0);
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    await view.rerender({ load, ready: true });
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(screen.getByTestId('readiness-loading')).toBeTruthy();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => {
      recovery.resolve(buildHealth());
      await recovery.promise;
    });
    expect(await screen.findByText('Local checks passed')).toBeTruthy();
  });

  it('keeps the refusal latch across a lost readiness, so a recovered visit stays closed', async () => {
    const onAccessLost = jest.fn();
    const load = jest.fn(async () => {
      throw refusal(403);
    });
    const view = await mount({ load, onAccessLost });
    expect(await screen.findByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
    await view.rerender({ load, ready: false, onAccessLost });
    await view.rerender({ load, ready: true, onAccessLost });
    expect(screen.getByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('refuses a body whose duplicated provider check fakes a verified, ready Meta side', async () => {
    const base = buildHealth();
    const forged = buildHealth({
      overall: 'ready',
      providerVerification: 'verified',
      checks: base.checks.map((check) =>
        check.key === 'appReview'
          ? { key: 'providerPermissions' as const, state: 'ok' as const }
          : check
      ),
    });
    await mount({ load: async () => forged });
    expect(await screen.findByText(READINESS_STRINGS.unknownBody)).toBeTruthy();
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
  });

  it('discards the result of a loader replaced mid-read and reads again with the new one', async () => {
    const old = deferred<ReceiptHealth>();
    const first = jest.fn((): Promise<ReceiptHealth> => old.promise);
    const second = jest.fn(async () => buildHealth());
    const view = await mount({ load: first });
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    await view.rerender({ load: second });
    await act(async () => {
      old.resolve(buildUnhealthy());
      await old.promise;
    });
    expect(await screen.findByText('Local checks passed')).toBeTruthy();
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('shows a retired read as loading, never as a failure', async () => {
    await mount({
      load: async () => {
        throw new ReadinessRetiredError();
      },
    });
    await waitFor(() => expect(screen.getByTestId('readiness-loading')).toBeTruthy());
    expect(screen.queryByText(READINESS_STRINGS.unknownBody)).toBeNull();
  });

  it('uses the latest loader for the same scope', async () => {
    const first = jest.fn(async () => buildHealth());
    const second = jest.fn(async () => buildHealth());
    const view = await mount({ load: first, ready: false });
    await view.rerender({ load: second, ready: true });
    await screen.findByText('Local checks passed');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('freshness while offline', () => {
  it('shows an offline notice instead of a cached snapshot and reads again on recovery', async () => {
    const recovery = deferred<ReceiptHealth>();
    const load = jest
      .fn<Promise<ReceiptHealth>, [AbortSignal?]>()
      .mockResolvedValueOnce(buildUnhealthy())
      .mockReturnValueOnce(recovery.promise);
    const view = await mount({ load });
    expect(await screen.findByTestId('readiness-overall')).toHaveTextContent(
      textMatching('Needs attention')
    );
    await view.rerender({ load, online: false });
    expect(screen.getByText(READINESS_STRINGS.offlineTitle)).toBeTruthy();
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(retainedData(view.client)).toHaveLength(0);
    await view.rerender({ load, online: true });
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(screen.getByTestId('readiness-loading')).toBeTruthy();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => {
      recovery.resolve(buildHealth());
      await recovery.promise;
    });
    expect(await screen.findByText('Local checks passed')).toBeTruthy();
  });

  it('keeps the refusal latch across an offline spell and never claims Meta is ready', async () => {
    const onAccessLost = jest.fn();
    const load = jest.fn(async () => {
      throw refusal(401);
    });
    const view = await mount({ load, onAccessLost });
    expect(await screen.findByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
    await view.rerender({ load, online: false, onAccessLost });
    expect(screen.getByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
    await view.rerender({ load, online: true, onAccessLost });
    expect(screen.getByText(READINESS_STRINGS.forbiddenTitle)).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
    expect(onAccessLost).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
  });
});

describe('workspace id used by the fixtures', () => {
  it('matches the default scope', () => {
    expect(buildHealth().workspaceId).toBe(WORKSPACE_ID);
    expect(ADMIN_SCOPE.workspaceId).toBe(WORKSPACE_ID);
  });
});
