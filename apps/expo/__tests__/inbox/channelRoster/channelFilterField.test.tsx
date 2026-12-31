import { InboxChannelFilterField } from '@/inbox/channelRoster';
import { ThemeModeProvider } from '@repo/ui';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { buildRosterChannel } from '../../utils/fakeChannelRoster';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

const SHOP_ONE = buildRosterChannel(1, { displayName: 'Asha Boutique' });
const SHOP_TWO = buildRosterChannel(2, {
  type: 'instagram',
  displayName: 'Asha Insta',
  status: 'disconnected',
});

function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

type Roster = Parameters<typeof InboxChannelFilterField>[0]['roster'];

// Renders the selector over a roster state with the callbacks the test watches.
async function renderField(roster: Partial<Roster> = {}, value?: string) {
  const onChange = jest.fn();
  const retry = jest.fn();
  await render(
    <InboxChannelFilterField
      onChange={onChange}
      roster={{ status: 'ready', channels: [], truncated: false, retry, ...roster }}
      value={value}
    />,
    { wrapper: Wrapper }
  );
  return { onChange, retry };
}

describe('InboxChannelFilterField', () => {
  it('renders nothing until the roster has been asked for', async () => {
    await renderField({ status: 'idle' });
    expect(screen.queryByTestId('inbox-channel-filter')).toBeNull();
  });

  it('announces loading as busy and offers no choice yet', async () => {
    await renderField({ status: 'loading' });
    expect(screen.getByText('Loading channels')).toBeOnTheScreen();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('explains a failed read, keeps the dates usable, and retries on request', async () => {
    const { retry } = await renderField({ status: 'error' });
    expect(
      screen.getByText('Channels could not be loaded. You can still filter by date.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('radio')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Retry loading channels' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('says there are no channels when the workspace has none, and still offers All channels, checked', async () => {
    await renderField({ status: 'empty' });
    expect(screen.getByText('No channels are connected yet.')).toBeOnTheScreen();
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'All channels', checked: true })).toBeOnTheScreen();
    expect(screen.queryByText(/no longer available/)).toBeNull();
  });

  it('lets a previously selected channel that disappeared be cleared when the roster is now empty', async () => {
    const { onChange } = await renderField({ status: 'empty' }, SHOP_TWO.id);
    expect(
      screen.getByText(
        'The selected channel is no longer available. Choose another or all channels.'
      )
    ).toBeOnTheScreen();
    expect(screen.getByText('No channels are connected yet.')).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'All channels', checked: false })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('radio', { name: 'All channels' }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('moves between ready, empty and ready again, showing and removing the notice with the roster', async () => {
    const onChange = jest.fn();
    const retry = jest.fn();
    const roster = (status: 'ready' | 'empty', channels: (typeof SHOP_ONE)[]) => ({
      status,
      channels,
      truncated: false,
      retry,
    });
    const view = (status: 'ready' | 'empty', channels: (typeof SHOP_ONE)[]) => (
      <InboxChannelFilterField
        onChange={onChange}
        roster={roster(status, channels)}
        value={SHOP_TWO.id}
      />
    );
    const { rerender } = await render(view('ready', [SHOP_ONE, SHOP_TWO]), { wrapper: Wrapper });
    expect(screen.queryByText(/no longer available/)).toBeNull();
    expect(screen.getByRole('radio', { name: /Asha Insta/, checked: true })).toBeOnTheScreen();
    // The roster is read again and the chosen channel is gone from a non-empty roster.
    await rerender(view('ready', [SHOP_ONE]));
    expect(screen.getByText(/no longer available/)).toBeOnTheScreen();
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    // Then the roster is empty: the notice stays and All channels is still there to clear it.
    await rerender(view('empty', []));
    expect(screen.getByText(/no longer available/)).toBeOnTheScreen();
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    // Then the channel is back: the notice goes and the channel is checked again.
    await rerender(view('ready', [SHOP_ONE, SHOP_TWO]));
    expect(screen.queryByText(/no longer available/)).toBeNull();
    expect(screen.getByRole('radio', { name: /Asha Insta/, checked: true })).toBeOnTheScreen();
    // A failed read in between hides the choices rather than showing a stale list.
    await rerender(
      <InboxChannelFilterField
        onChange={onChange}
        roster={{ status: 'error', channels: [], truncated: false, retry }}
        value={SHOP_TWO.id}
      />
    );
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(/no longer available/)).toBeNull();
  });

  it('lists All channels and exactly the roster channels as one radio group with spoken names', async () => {
    await renderField({ channels: [SHOP_ONE, SHOP_TWO] });
    // The group is a container, not a single accessible element, so its role is read from the labelled node.
    expect(screen.getByLabelText('Filter by channel')).toHaveProp(
      'accessibilityRole',
      'radiogroup'
    );
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'All channels' })).toBeOnTheScreen();
    expect(
      screen.getByRole('radio', { name: 'Asha Boutique, WhatsApp, Connected' })
    ).toBeOnTheScreen();
    expect(
      screen.getByRole('radio', { name: 'Asha Insta, Instagram, Disconnected' })
    ).toBeOnTheScreen();
  });

  it('checks All channels with no value, and the chosen channel with a value', async () => {
    const { unmount } = await render(
      <InboxChannelFilterField
        onChange={jest.fn()}
        roster={{
          status: 'ready',
          channels: [SHOP_ONE, SHOP_TWO],
          truncated: false,
          retry: jest.fn(),
        }}
        value={undefined}
      />,
      { wrapper: Wrapper }
    );
    expect(screen.getByRole('radio', { name: 'All channels', checked: true })).toBeOnTheScreen();
    await unmount();
    await renderField({ channels: [SHOP_ONE, SHOP_TWO] }, SHOP_TWO.id.toUpperCase());
    expect(
      screen.getByRole('radio', { name: 'Asha Insta, Instagram, Disconnected', checked: true })
    ).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'All channels', checked: false })).toBeOnTheScreen();
  });

  it('reports the chosen channel id, or undefined for All channels', async () => {
    const { onChange } = await renderField({ channels: [SHOP_ONE, SHOP_TWO] }, SHOP_ONE.id);
    await fireEvent.press(screen.getByRole('radio', { name: /Asha Insta/ }));
    expect(onChange).toHaveBeenLastCalledWith(SHOP_TWO.id);
    await fireEvent.press(screen.getByRole('radio', { name: 'All channels' }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('says when the selected channel is no longer in the roster and checks nothing', async () => {
    await renderField({ channels: [SHOP_ONE] }, SHOP_TWO.id);
    expect(
      screen.getByText(
        'The selected channel is no longer available. Choose another or all channels.'
      )
    ).toBeOnTheScreen();
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  });

  it('notes when the roster was cut at the page cap', async () => {
    await renderField({ channels: [SHOP_ONE], truncated: true });
    expect(screen.getByText('Showing the first 1 channels.')).toBeOnTheScreen();
  });
});
