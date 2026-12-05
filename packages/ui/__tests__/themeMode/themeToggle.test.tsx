import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { ThemeModeContext } from '../../src/themeMode/themeModeContext';
import { ThemeToggle } from '../../src/themeMode/themeToggle';
import type { ThemeMode, ThemeModeContextValue } from '../../src/themeMode/types';

// Renders the toggle under a ThemeModeContext value that reports the given mode and records toggles.
async function renderToggle(mode: ThemeMode) {
  const toggleMode = jest.fn();
  const value: ThemeModeContextValue = { mode, setMode: jest.fn(), toggleMode };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ThemeModeContext.Provider value={value}>{children}</ThemeModeContext.Provider>
  );
  await render(<ThemeToggle />, { wrapper });
  return toggleMode;
}

describe('ThemeToggle', () => {
  it('offers the switch to dark theme while the light theme is shown', async () => {
    await renderToggle('light');

    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeOnTheScreen();
  });

  it('offers the switch to light theme while the dark theme is shown', async () => {
    await renderToggle('dark');

    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeOnTheScreen();
  });

  it('switches the mode when the button is pressed', async () => {
    const toggleMode = await renderToggle('light');

    await fireEvent.press(screen.getByTestId('theme-toggle'));

    expect(toggleMode).toHaveBeenCalledTimes(1);
  });
});
