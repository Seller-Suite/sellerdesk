import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeModeProvider, type ThemeModeStorage } from '@repo/ui';
import type { ReactNode } from 'react';

import { BrandHeader, Wordmark } from '../../../src/components/brandHeader';

const storage: ThemeModeStorage = { read: () => 'light', write: jest.fn() };

// Supplies the theme mode the header toggle needs.
function Wrapper({ children }: { children: ReactNode }) {
  return <ThemeModeProvider storage={storage}>{children}</ThemeModeProvider>;
}

describe('BrandHeader', () => {
  it('renders the lockup and the theme toggle without a tagline', async () => {
    await render(<BrandHeader />, { wrapper: Wrapper });

    expect(screen.getByText('SellerDesk')).toBeOnTheScreen();
    expect(await screen.findByRole('button', { name: 'Switch to dark theme' })).toBeOnTheScreen();
    expect(screen.queryByText('Customer conversations, made simple.')).toBeNull();
  });

  it('spreads the lockup and toggle to opposite edges', async () => {
    await render(<BrandHeader />, { wrapper: Wrapper });

    expect(screen.getByTestId('auth-brand-header')).toHaveProp(
      'className',
      'w-full flex-row items-center justify-between px-4 py-4 lg:px-8 lg:pb-0 lg:pt-8'
    );
  });

  it('switches the toggle label after it is pressed', async () => {
    await render(<BrandHeader />, { wrapper: Wrapper });

    await fireEvent.press(await screen.findByRole('button', { name: 'Switch to dark theme' }));

    expect(await screen.findByRole('button', { name: 'Switch to light theme' })).toBeOnTheScreen();
  });

  it('renders the lockup on its own', async () => {
    await render(<Wordmark />);

    expect(screen.getByText('SellerDesk')).toBeOnTheScreen();
  });
});
