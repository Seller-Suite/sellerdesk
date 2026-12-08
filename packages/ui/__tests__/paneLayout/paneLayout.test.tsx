import { cleanup, render, screen } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import { useEffect } from 'react';

import { breakpoints } from '@repo/theme';

import { PaneLayout, type PaneLayoutProps } from '../../src/paneLayout';
import { Text } from '../../src/text';

// Sets the window width that useIsWideLayout and useIsDockedLayout read through useWindowDimensions.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

// Thread content that reports each mount, so a test can tell whether the pane was remounted.
function MountProbe({ onMount }: { onMount: () => void }) {
  useEffect(() => {
    onMount();
  }, [onMount]);

  return <Text>Thread</Text>;
}

// Builds the pane slots with a mount probe in the detail pane.
function buildPanes(onDetailMount: () => void, overrides: Partial<PaneLayoutProps> = {}) {
  return {
    aside: <Text>Customer aside</Text>,
    detail: <MountProbe onMount={onDetailMount} />,
    list: <Text>Conversation list</Text>,
    mobilePane: 'list' as const,
    ...overrides,
  } satisfies PaneLayoutProps;
}

describe('PaneLayout', () => {
  afterEach(async () => {
    // Unmount first, so the width change does not update a mounted tree outside act().
    await cleanup();
    setWindowWidth(390);
  });

  describe('wide layout below the xl breakpoint', () => {
    beforeEach(() => {
      setWindowWidth(breakpoints.lg);
    });

    it('shows the list and the detail pane side by side', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} />);

      expect(screen.getByText('Conversation list')).toBeOnTheScreen();
      expect(screen.getByText('Thread')).toBeOnTheScreen();
    });

    it('does not dock the aside, even when it is open, so the caller shows it as an overlay', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} isAsideOpen />);

      expect(screen.queryByText('Customer aside')).toBeNull();
      expect(screen.getByText('Thread')).toBeOnTheScreen();
    });
  });

  describe('docked layout at the xl breakpoint and up', () => {
    beforeEach(() => {
      setWindowWidth(breakpoints.xl);
    });

    it('leaves the aside out of the tree while it is closed', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} isAsideOpen={false} />);

      expect(screen.queryByText('Customer aside')).toBeNull();
    });

    it('mounts the aside when it is open', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} isAsideOpen />);

      expect(screen.getByText('Customer aside')).toBeOnTheScreen();
    });

    it('does not remount the detail pane when the aside is toggled', async () => {
      const onDetailMount = jest.fn();
      const { rerender } = await render(
        <PaneLayout {...buildPanes(onDetailMount)} isAsideOpen={false} />
      );

      await rerender(<PaneLayout {...buildPanes(onDetailMount)} isAsideOpen />);
      await rerender(<PaneLayout {...buildPanes(onDetailMount)} isAsideOpen={false} />);

      expect(onDetailMount).toHaveBeenCalledTimes(1);
    });

    it('ignores mobilePane and shows every pane it is given', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} isAsideOpen mobilePane="detail" />);

      expect(screen.getByText('Conversation list')).toBeOnTheScreen();
      expect(screen.getByText('Thread')).toBeOnTheScreen();
      expect(screen.getByText('Customer aside')).toBeOnTheScreen();
    });
  });

  describe('narrow layout', () => {
    beforeEach(() => {
      setWindowWidth(breakpoints.lg - 1);
    });

    it('shows only the list when mobilePane is list', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} mobilePane="list" />);

      expect(screen.getByText('Conversation list')).toBeOnTheScreen();
      expect(screen.queryByText('Thread')).toBeNull();
    });

    it('shows only the detail pane when mobilePane is detail', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} mobilePane="detail" />);

      expect(screen.getByText('Thread')).toBeOnTheScreen();
      expect(screen.queryByText('Conversation list')).toBeNull();
    });

    it('never mounts the aside, even when it is open', async () => {
      await render(<PaneLayout {...buildPanes(jest.fn())} isAsideOpen mobilePane="detail" />);

      expect(screen.queryByText('Customer aside')).toBeNull();
    });
  });

  describe('breakpoint', () => {
    it('uses the wide layout at exactly the lg breakpoint', async () => {
      setWindowWidth(breakpoints.lg);

      await render(<PaneLayout {...buildPanes(jest.fn())} mobilePane="list" />);

      expect(screen.getByText('Thread')).toBeOnTheScreen();
    });

    it('uses the narrow layout one point below the lg breakpoint', async () => {
      setWindowWidth(breakpoints.lg - 1);

      await render(<PaneLayout {...buildPanes(jest.fn())} mobilePane="list" />);

      expect(screen.queryByText('Thread')).toBeNull();
    });

    it('docks the aside at exactly the xl breakpoint', async () => {
      setWindowWidth(breakpoints.xl);

      await render(<PaneLayout {...buildPanes(jest.fn())} isAsideOpen />);

      expect(screen.getByText('Customer aside')).toBeOnTheScreen();
    });

    it('does not dock the aside one point below the xl breakpoint', async () => {
      setWindowWidth(breakpoints.xl - 1);

      await render(<PaneLayout {...buildPanes(jest.fn())} isAsideOpen />);

      expect(screen.queryByText('Customer aside')).toBeNull();
      expect(screen.getByText('Thread')).toBeOnTheScreen();
    });
  });
});
