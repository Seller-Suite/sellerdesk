import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StrictMode } from 'react';

import {
  SyntheticWhatsAppLifecycle,
  type SyntheticWhatsAppLifecycleProps,
} from '@/connect/whatsapp/syntheticLifecycle';

const WORKSPACE = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const ATTEMPT = '27c192dc-2546-4504-a680-8773a763bfd4';
const CHANNEL = '81366ccb-dd14-4ad3-8312-de576969d5a2';
const USER = '6ed3b33d-8337-4716-bfc9-b48fcc5b1f0f';
const MEMBER = '9af8e62b-e870-4e53-94eb-babb7d8b31bf';
const ORIGIN = 'https://app.example.test';
const TICKET = 'T'.repeat(43);
const SETUP = `${ORIGIN}/connect/whatsapp#workspaceId=${WORKSPACE}&ticket=${TICKET}`;
const expiresAt = '2027-01-02T00:00:00Z';
const startResponse = () =>
  Response.json({ attemptId: ATTEMPT, setupUrl: SETUP, expiresAt }, { status: 201 });
const readResponse = () =>
  Response.json({
    attemptId: ATTEMPT,
    channelType: 'whatsapp',
    status: 'completed',
    failureReason: null,
    resultChannelId: CHANNEL,
    expiresAt,
  });

function fixture() {
  const controller = new AbortController();
  const fetcher = jest.fn<
    ReturnType<typeof fetch>,
    [Parameters<typeof fetch>[0] | URL, RequestInit?]
  >();
  const props: SyntheticWhatsAppLifecycleProps = {
    scope: {
      workspaceId: WORKSPACE,
      actorUserId: USER,
      memberId: MEMBER,
      authSignal: controller.signal,
    },
    syntheticClient: { baseUrl: ORIGIN, trustedSetupOrigin: ORIGIN, fetch: fetcher },
    openSyntheticSetup: jest.fn(),
  };
  return { props, fetcher, controller };
}

async function press(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

describe('SyntheticWhatsAppLifecycle staged host', () => {
  it('starts once, opens a validated setup ticket, reads the result, disconnects, and reconnects the same channel', async () => {
    const { props, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(startResponse())
      .mockResolvedValueOnce(readResponse())
      .mockResolvedValueOnce(Response.json({ channelId: CHANNEL, status: 'disconnected' }))
      .mockResolvedValueOnce(startResponse());
    await render(
      <StrictMode>
        <SyntheticWhatsAppLifecycle {...props} />
      </StrictMode>
    );
    await press('Start synthetic setup');
    expect(props.openSyntheticSetup).toHaveBeenCalledTimes(1);
    expect(props.openSyntheticSetup).toHaveBeenCalledWith(SETUP);
    expect(screen.queryByText(TICKET)).not.toBeOnTheScreen();
    expect(
      screen.queryByRole('button', { name: 'Disconnect synthetic channel' })
    ).not.toBeOnTheScreen();
    await press('Check setup status');
    expect(screen.getByText('Last verified attempt: completed')).toBeOnTheScreen();
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'GET', cache: 'no-store' });
    await press('Disconnect synthetic channel');
    expect(fetcher.mock.calls[2]?.[1]).toMatchObject({ method: 'DELETE', cache: 'no-store' });
    expect(screen.getByText('Synthetic channel disconnected.')).toBeOnTheScreen();
    await press('Reconnect synthetic channel');
    expect(JSON.parse(String(fetcher.mock.calls[3]?.[1]?.body))).toEqual({
      returnTarget: 'web',
      reconnectChannelId: CHANNEL,
    });
  });

  it('never launches an old setup URL after A → B → A and refuses an aborted active visit', async () => {
    const { props, fetcher, controller } = fixture();
    let resolve!: (response: Response) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const view = await render(<SyntheticWhatsAppLifecycle {...props} />);
    await press('Start synthetic setup');
    const firstSignal = fetcher.mock.calls[0]?.[1]?.signal;
    await view.rerender(
      <SyntheticWhatsAppLifecycle {...props} scope={{ ...props.scope, actorUserId: MEMBER }} />
    );
    await view.rerender(<SyntheticWhatsAppLifecycle {...props} />);
    await act(async () => {
      resolve(startResponse());
    });
    expect(firstSignal?.aborted).toBe(true);
    expect(props.openSyntheticSetup).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start synthetic setup' })).toBeOnTheScreen();
    await act(async () => controller.abort());
    expect(screen.getByText('This visit no longer has access.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Start synthetic setup' })).not.toBeOnTheScreen();
  });

  it('clears an earlier completed status on an authoritative read refusal, with no further actions', async () => {
    const { props, fetcher } = fixture();
    fetcher
      .mockResolvedValueOnce(startResponse())
      .mockResolvedValueOnce(readResponse())
      .mockResolvedValueOnce(
        Response.json({ error: { code: 'forbidden', message: 'No access' } }, { status: 403 })
      );
    await render(<SyntheticWhatsAppLifecycle {...props} />);
    await press('Start synthetic setup');
    await press('Check setup status');
    await press('Check setup status');
    expect(screen.getByText('This visit no longer has access.')).toBeOnTheScreen();
    expect(screen.queryByText('Last verified attempt: completed')).not.toBeOnTheScreen();
    expect(
      screen.queryByRole('button', { name: 'Disconnect synthetic channel' })
    ).not.toBeOnTheScreen();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('does not retry an unconfirmed mutation or display a stale setup URL', async () => {
    const { props, fetcher } = fixture();
    fetcher.mockRejectedValueOnce(new Error('transport lost'));
    await render(<SyntheticWhatsAppLifecycle {...props} />);
    await press('Start synthetic setup');
    expect(
      screen.getByText('The outcome is unconfirmed. No further writes are allowed in this visit.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Start synthetic setup' })).not.toBeOnTheScreen();
    expect(props.openSyntheticSetup).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('does not offer a new attempt when the provider outcome is unknown', async () => {
    const { props, fetcher } = fixture();
    fetcher.mockResolvedValueOnce(startResponse()).mockResolvedValueOnce(
      Response.json({
        attemptId: ATTEMPT,
        channelType: 'whatsapp',
        status: 'unknown',
        failureReason: 'provider_unconfirmed',
        resultChannelId: null,
        expiresAt,
      })
    );
    await render(<SyntheticWhatsAppLifecycle {...props} />);
    await press('Start synthetic setup');
    await press('Check setup status');
    expect(screen.getByText('Last verified attempt: unknown')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Start another attempt' })).not.toBeOnTheScreen();
    expect(
      screen.queryByRole('button', { name: 'Disconnect synthetic channel' })
    ).not.toBeOnTheScreen();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not apply a late status response after the synthetic client is replaced', async () => {
    const { props, fetcher } = fixture();
    let resolve!: (response: Response) => void;
    fetcher.mockResolvedValueOnce(startResponse()).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const view = await render(<SyntheticWhatsAppLifecycle {...props} />);
    await press('Start synthetic setup');
    await press('Check setup status');
    const readSignal = fetcher.mock.calls[1]?.[1]?.signal;
    await view.rerender(
      <SyntheticWhatsAppLifecycle {...props} syntheticClient={{ ...props.syntheticClient }} />
    );
    await act(async () => resolve(readResponse()));
    expect(readSignal?.aborted).toBe(true);
    expect(screen.queryByText('Last verified attempt: completed')).not.toBeOnTheScreen();
    expect(
      screen.queryByRole('button', { name: 'Disconnect synthetic channel' })
    ).not.toBeOnTheScreen();
  });
});
