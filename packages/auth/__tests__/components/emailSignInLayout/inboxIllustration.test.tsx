import { render, screen } from '@testing-library/react-native';
import { ThemeModeProvider, type ThemeMode, type ThemeModeStorage } from '@repo/ui';
import type { ReactNode } from 'react';

import { InboxIllustration } from '../../../src/components/emailSignInLayout/inboxIllustration';
import { PREVIEW_CONVERSATIONS } from '../../../src/components/emailSignInLayout/constants';

/** Builds a wrapper that shows the given theme mode. */
function wrapperFor(mode: ThemeMode) {
  const storage: ThemeModeStorage = { read: () => mode, write: jest.fn() };
  return function Wrapper({ children }: { children: ReactNode }) {
    return <ThemeModeProvider storage={storage}>{children}</ThemeModeProvider>;
  };
}

const HIDDEN = { includeHiddenElements: true } as const;

describe('InboxIllustration', () => {
  it('is hidden from assistive technology because it is decorative artwork', async () => {
    await render(<InboxIllustration />, { wrapper: wrapperFor('light') });

    expect(screen.queryByText('Unified Inbox')).toBeNull();
    expect(screen.getByText('Unified Inbox', HIDDEN)).toBeOnTheScreen();
  });

  it('draws the inbox card with the unread count and the create order action', async () => {
    await render(<InboxIllustration />, { wrapper: wrapperFor('light') });

    expect(screen.getByText('Unified Inbox', HIDDEN)).toBeOnTheScreen();
    expect(screen.getByText('24', HIDDEN)).toBeOnTheScreen();
    expect(screen.getByText('Create order', HIDDEN)).toBeOnTheScreen();
  });

  it('lists every sample conversation with its message and time', async () => {
    await render(<InboxIllustration />, { wrapper: wrapperFor('light') });

    for (const { name, message, time } of PREVIEW_CONVERSATIONS) {
      expect(screen.getByText(name, HIDDEN)).toBeOnTheScreen();
      expect(screen.getByText(message, HIDDEN)).toBeOnTheScreen();
      expect(screen.getByText(time, HIDDEN)).toBeOnTheScreen();
    }
  });

  it.each(['light', 'dark'] as const)(
    'has no future channels strip in the %s theme',
    async (mode) => {
      await render(<InboxIllustration />, { wrapper: wrapperFor(mode) });

      expect(screen.queryByText('Future channels', HIDDEN)).toBeNull();
    }
  );
});
