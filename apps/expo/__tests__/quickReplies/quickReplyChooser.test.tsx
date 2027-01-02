import { createQuickReplyReadClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { StrictMode, useLayoutEffect, type ComponentProps } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { StagedQuickReplyChooser } from '../../src/quickReplies/quickReplyChooser';
import type { QuickReplyOpening } from '../../src/quickReplies/types';
import { createTestQueryClient } from '../utils/shellTestProviders';

let mockRetainedInsert: (() => void) | undefined;
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      if (props.label === 'Insert into draft') {
        mockRetainedInsert = () => {
          // The feature closure does not inspect the event; use a synthetic press event.
          props.onPress?.({} as Parameters<NonNullable<typeof props.onPress>>[0]);
        };
      }
      return jest
        .requireActual<typeof import('react')>('react')
        .createElement(actual.Button, props);
    },
  };
});

const workspaceId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const memberId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5e';
const userId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5f';
const sessionId = '58a1d2c3-5e6f-4a7b-8c9d-0e1f2a3b4c5f';
const permissions = ['inbox.read', 'inbox.reply'] as const;
const first = {
  id: memberId,
  shortcut: 'hours',
  body: 'Saved hours',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
};
const second = { ...first, id: userId, shortcut: 'shipping', body: 'Saved shipping' };
const fixture = {
  sessionId,
  workspaceId,
  memberId,
  userId,
  permissions,
  items: [first, second],
  nextCursor: null,
};

type MountOptions = {
  strict?: boolean;
  fetch?: () => Promise<Response>;
};
async function mount(enabled = true, draft = true, options: MountOptions = {}) {
  const fetchMock = jest.fn(options.fetch ?? (async () => Response.json(fixture)));
  const client = createQuickReplyReadClient('https://api.test', { fetch: fetchMock });
  let live = true;
  const insertText = jest.fn();
  const registration = {};
  let opening: QuickReplyOpening = Object.freeze({
    attempt: Object.freeze({
      client,
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions,
      isCurrent: () => live,
    }),
    isCurrent: () => live,
    ...(draft
      ? {
          draft: {
            conversationId: 'conversation',
            registration,
            getLiveRegistration: () => (live ? registration : null),
            getConversationId: () => (live ? 'conversation' : null),
            isCurrent: () => live,
            insertText,
          },
        }
      : {}),
  });
  const listeners = new Set<() => void>();
  const createProof = () => ({
    getSnapshot: () => (live ? opening : null),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  let proof = createProof();
  const queryClient = createTestQueryClient();
  const storage = { read: () => 'light' as const, write: jest.fn() };
  const setupEffect = jest.fn();
  const cleanupEffect = jest.fn();
  function Probe() {
    useLayoutEffect(() => {
      setupEffect();
      return () => {
        cleanupEffect();
      };
    }, []);
    return null;
  }
  function tree() {
    const content = (
      <ThemeModeProvider storage={storage}>
        <QueryClientProvider client={queryClient}>
          <Probe />
          <StagedQuickReplyChooser openingProof={proof} enabled={enabled} />
        </QueryClientProvider>
      </ThemeModeProvider>
    );
    return options.strict ? <StrictMode>{content}</StrictMode> : content;
  }
  const view = await render(tree());
  return {
    fetchMock,
    insertText,
    queryClient,
    setupEffect,
    cleanupEffect,
    replaceProof: async () => {
      // The same immutable actor opening can be subscribed by a fresh committed effect.
      proof = createProof();
      await view.rerender(tree());
    },
    replaceOpening: async () => {
      await act(async () => {
        opening = Object.freeze({ ...opening });
        for (const listener of [...listeners]) listener();
      });
    },
    retire: () => {
      live = false;
      listeners.forEach((listener) => listener());
    },
  };
}

describe('read-only saved reply chooser', () => {
  it('default-off gate performs no network access', async () => {
    const { fetchMock } = await mount(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Saved hours')).not.toBeOnTheScreen();
  });
  it('reads and previews only, then inserts explicitly into the original draft', async () => {
    const { fetchMock, insertText } = await mount();
    await screen.findByText('Saved hours');
    await fireEvent.press(screen.getByLabelText('Preview reply /hours'));
    expect(insertText).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Insert into draft'));
    expect(insertText).toHaveBeenCalledTimes(1);
    expect(insertText).toHaveBeenCalledWith('Saved hours');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects a retained confirmation after selecting a different reply', async () => {
    const { insertText } = await mount();
    await screen.findByText('Saved hours');
    await fireEvent.press(screen.getByLabelText('Preview reply /hours'));
    const retained = mockRetainedInsert;
    expect(retained).toBeDefined();
    await fireEvent.press(screen.getByLabelText('Preview reply /shipping'));
    await act(async () => retained?.());
    expect(insertText).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Insert into draft'));
    expect(insertText).toHaveBeenCalledTimes(1);
    expect(insertText).toHaveBeenCalledWith('Saved shipping');
  });
  it('settings read-only preview has no insert control', async () => {
    const { insertText } = await mount(true, false);
    await screen.findByText('Saved hours');
    await fireEvent.press(screen.getByLabelText('Preview reply /hours'));
    expect(screen.queryByText('Insert into draft')).not.toBeOnTheScreen();
    expect(insertText).not.toHaveBeenCalled();
  });
  it('reads successfully across actual StrictMode effect replay without reusing an aborted lifetime', async () => {
    const { fetchMock, setupEffect, cleanupEffect } = await mount(true, false, { strict: true });
    // Make the regression fail rather than falsely pass when a renderer suppresses StrictMode replay.
    expect(setupEffect).toHaveBeenCalledTimes(2);
    expect(cleanupEffect).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Saved hours')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Preview reply /hours'));
    expect(screen.getByTestId('quick-reply-preview')).toBeOnTheScreen();
    expect(screen.queryByText('Insert into draft')).not.toBeOnTheScreen();
  });

  it('retires a held result when the same opening receives a new committed lifetime', async () => {
    let finish!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fresh = { ...fixture, items: [{ ...second, body: 'Fresh saved reply' }] };
    let calls = 0;
    const f = await mount(true, true, {
      fetch: () => (++calls === 1 ? first : Promise.resolve(Response.json(fresh))),
    });
    await waitFor(() => expect(f.fetchMock).toHaveBeenCalledTimes(1));
    await f.replaceProof();
    expect(await screen.findByText('Fresh saved reply')).toBeOnTheScreen();
    await act(async () => {
      finish(Response.json(fixture));
      await first;
    });
    expect(screen.queryByText('Saved hours')).not.toBeOnTheScreen();
    expect(screen.getByText('Fresh saved reply')).toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(2);
    expect(f.insertText).not.toHaveBeenCalled();
  });

  it('rejects an old preview confirmation after a same-opening lifetime replacement', async () => {
    const f = await mount();
    await screen.findByText('Saved hours');
    await fireEvent.press(screen.getByLabelText('Preview reply /hours'));
    const retained = mockRetainedInsert;
    expect(retained).toBeDefined();
    await f.replaceProof();
    expect(await screen.findByText('Saved hours')).toBeOnTheScreen();
    expect(screen.queryByTestId('quick-reply-preview')).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Preview reply /shipping'));
    await act(async () => retained?.());
    expect(f.insertText).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Insert into draft'));
    expect(f.insertText).toHaveBeenCalledTimes(1);
    expect(f.insertText).toHaveBeenCalledWith('Saved shipping');
  });

  it('latches a late genuine refusal across a replay of the same immutable opening only', async () => {
    let finish!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let calls = 0;
    const f = await mount(true, true, {
      fetch: () => (++calls === 1 ? first : Promise.resolve(Response.json(fixture))),
    });
    await waitFor(() => expect(f.fetchMock).toHaveBeenCalledTimes(1));
    await f.replaceProof();
    expect(await screen.findByText('Saved hours')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Preview reply /hours'));
    const retained = mockRetainedInsert;
    await act(async () => {
      finish(
        Response.json(
          { error: { code: 'forbidden', message: 'TEST-ONLY refused' } },
          { status: 403 }
        )
      );
      await first;
    });
    expect(
      await screen.findByText('Quick replies are unavailable for this workspace or session.')
    ).toBeOnTheScreen();
    expect(screen.queryByText('Saved hours')).not.toBeOnTheScreen();
    expect(screen.queryByText('Insert into draft')).not.toBeOnTheScreen();
    await act(async () => retained?.());
    expect(f.insertText).not.toHaveBeenCalled();
  });

  it('does not carry a retired opening refusal into a newly published opening', async () => {
    let finish!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let calls = 0;
    const f = await mount(true, false, {
      fetch: () => (++calls === 1 ? first : Promise.resolve(Response.json(fixture))),
    });
    await waitFor(() => expect(f.fetchMock).toHaveBeenCalledTimes(1));
    await f.replaceOpening();
    expect(await screen.findByText('Saved hours')).toBeOnTheScreen();
    await act(async () => {
      finish(
        Response.json(
          { error: { code: 'forbidden', message: 'TEST-ONLY refused' } },
          { status: 403 }
        )
      );
      await first;
    });
    expect(screen.getByText('Saved hours')).toBeOnTheScreen();
    expect(
      screen.queryByText('Quick replies are unavailable for this workspace or session.')
    ).not.toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('removes private preview after synchronous opening retirement', async () => {
    const { retire, insertText } = await mount();
    await screen.findByText('Saved hours');
    await fireEvent.press(screen.getByLabelText('Preview reply /hours'));
    await act(async () => retire());
    await waitFor(() => expect(screen.queryByText('Saved hours')).not.toBeOnTheScreen());
    expect(screen.queryByText('Insert into draft')).not.toBeOnTheScreen();
    expect(insertText).not.toHaveBeenCalled();
  });
});
