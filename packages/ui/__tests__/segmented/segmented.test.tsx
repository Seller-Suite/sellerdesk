import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, View } from 'react-native';
import type { ReactElement } from 'react';

import { Segmented, type SegmentedItem } from '../../src/segmented';

const FILTER_ITEMS: SegmentedItem[] = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread', count: 3 },
  { key: 'needsAction', label: 'Needs Action', count: 0 },
  { key: 'resolved', label: 'Resolved', count: 150 },
];

// Renders a probe View beside the element under test and returns the focus mock. RN's jest environment shares one
// focus mock across host views, so calls made by any tab are counted here (RNTL does not expose host refs).
async function renderWithFocusProbe(ui: ReactElement) {
  const probe: { node: View | null } = { node: null };

  await render(
    <>
      <View
        ref={(node) => {
          probe.node = node;
        }}
      />
      {ui}
    </>
  );

  if (!probe.node) throw new Error('Focus probe view did not mount');

  const focusMock = jest.mocked(probe.node.focus);
  focusMock.mockClear();

  return focusMock;
}

describe('Segmented', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders a labelled tablist with one tab per item', async () => {
    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="all"
      />
    );

    const tablist = screen.getByLabelText('Conversation filters');

    expect(tablist.props.accessibilityRole).toBe('tablist');
    expect(screen.getAllByRole('tab')).toHaveLength(4);
  });

  it('marks only the selected tab as selected', async () => {
    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="unread"
      />
    );

    expect(screen.getByRole('tab', { name: 'Unread, 3', selected: true })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'All', selected: false })).toBeOnTheScreen();
  });

  it('calls onChange with the key of a tab that is not selected', async () => {
    const onChange = jest.fn();

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={onChange}
        value="all"
      />
    );
    await fireEvent.press(screen.getByRole('tab', { name: 'Resolved, 150' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('resolved');
  });

  it('does not call onChange when the selected tab is pressed again', async () => {
    const onChange = jest.fn();

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={onChange}
        value="all"
      />
    );
    await fireEvent.press(screen.getByRole('tab', { name: 'All' }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the count as a badge, hides a zero count and caps large counts at 99+', async () => {
    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="all"
      />
    );

    expect(screen.getByText('3')).toBeOnTheScreen();
    expect(screen.getByText('99+')).toBeOnTheScreen();
    expect(screen.queryByText('0')).toBeNull();
  });

  it('keeps the exact count in the accessible name for a zero or large count', async () => {
    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="all"
      />
    );

    expect(screen.getByRole('tab', { name: 'Needs Action, 0' })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Resolved, 150' })).toBeOnTheScreen();
  });

  it('gives every tab a 44 pt minimum height', async () => {
    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="all"
      />
    );

    for (const tab of screen.getAllByRole('tab')) {
      expect(tab.props.className).toContain('min-h-11');
    }
  });

  it('gives a roving tabindex on web, with only the selected tab in the tab order', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="unread"
      />
    );

    expect(screen.getByRole('tab', { name: 'All' }).props.tabIndex).toBe(-1);
    expect(screen.getByRole('tab', { name: 'Unread, 3' }).props.tabIndex).toBe(0);
    expect(screen.getByRole('tab', { name: 'Resolved, 150' }).props.tabIndex).toBe(-1);
  });

  it('sets no tabIndex on native', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="unread"
      />
    );

    expect(screen.getByRole('tab', { name: 'All' }).props.tabIndex).toBeUndefined();
  });

  it('moves the selection to the next tab on ArrowRight and prevents the default scroll', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    const onChange = jest.fn();
    const preventDefault = jest.fn();

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={onChange}
        value="all"
      />
    );
    await fireEvent(screen.getByRole('tab', { name: 'All' }), 'keyDown', {
      nativeEvent: { key: 'ArrowRight' },
      preventDefault,
    });

    expect(onChange).toHaveBeenCalledWith('unread');
    expect(preventDefault).toHaveBeenCalled();
  });

  it('wraps from the last tab to the first on ArrowRight', async () => {
    const onChange = jest.fn();

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={onChange}
        value="resolved"
      />
    );
    await fireEvent(screen.getByRole('tab', { name: 'Resolved, 150' }), 'keyDown', {
      nativeEvent: { key: 'ArrowRight' },
    });

    expect(onChange).toHaveBeenCalledWith('all');
  });

  it('focuses the next tab on web when ArrowRight is pressed', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    const focusMock = await renderWithFocusProbe(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={jest.fn()}
        value="all"
      />
    );

    await fireEvent(screen.getByRole('tab', { name: 'All' }), 'keyDown', {
      nativeEvent: { key: 'ArrowRight' },
    });

    expect(focusMock).toHaveBeenCalledTimes(1);
  });

  it('does not call focus on native, where the keyboard handler still selects the tab', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const onChange = jest.fn();
    const focusMock = await renderWithFocusProbe(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={onChange}
        value="all"
      />
    );

    await fireEvent(screen.getByRole('tab', { name: 'All' }), 'keyDown', {
      nativeEvent: { key: 'ArrowRight' },
    });

    expect(onChange).toHaveBeenCalledWith('unread');
    expect(focusMock).not.toHaveBeenCalled();
  });

  it('moves the selection on ArrowLeft, Home and End', async () => {
    const onChange = jest.fn();

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={onChange}
        value="needsAction"
      />
    );
    await fireEvent(screen.getByRole('tab', { name: 'Needs Action, 0' }), 'keyDown', {
      nativeEvent: { key: 'ArrowLeft' },
    });
    expect(onChange).toHaveBeenLastCalledWith('unread');

    await fireEvent(screen.getByRole('tab', { name: 'Needs Action, 0' }), 'keyDown', {
      nativeEvent: { key: 'Home' },
    });
    expect(onChange).toHaveBeenLastCalledWith('all');

    await fireEvent(screen.getByRole('tab', { name: 'Needs Action, 0' }), 'keyDown', {
      nativeEvent: { key: 'End' },
    });
    expect(onChange).toHaveBeenLastCalledWith('resolved');
  });

  it('ignores keys that do not navigate between tabs', async () => {
    const onChange = jest.fn();

    await render(
      <Segmented
        accessibilityLabel="Conversation filters"
        items={FILTER_ITEMS}
        onChange={onChange}
        value="all"
      />
    );
    await fireEvent(screen.getByRole('tab', { name: 'All' }), 'keyDown', {
      nativeEvent: { key: 'a' },
    });

    expect(onChange).not.toHaveBeenCalled();
  });
});
