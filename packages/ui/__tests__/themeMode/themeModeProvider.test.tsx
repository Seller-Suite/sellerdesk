import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import type { ColorSchemeName } from 'react-native';
import { Platform } from 'react-native';
import type { ReactNode } from 'react';

import { darkColors, lightColors } from '@repo/theme';

import { applyColorScheme } from '../../src/themeMode/applyColorScheme';
import { ThemeModeProvider, ThemeToggle, useThemeMode } from '../../src/themeMode';
import type { ThemeMode, ThemeModeStorage } from '../../src/themeMode';
import { useThemeColor } from '../../src/themeColor';

const mockUseColorScheme = jest.fn<ColorSchemeName | null, []>();

// Lets each test choose the system scheme.
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockUseColorScheme(),
}));

jest.mock('../../src/themeMode/applyColorScheme', () => ({ applyColorScheme: jest.fn() }));

// Builds an in-memory storage that resolves with the given saved mode.
function createStorage(savedMode: ThemeMode | null): jest.Mocked<ThemeModeStorage> {
  return { read: jest.fn(() => savedMode), write: jest.fn() };
}

// Wraps a hook or screen in a provider backed by the given storage.
function createWrapper(storage: ThemeModeStorage) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <ThemeModeProvider storage={storage}>{children}</ThemeModeProvider>;
  };
}

describe('ThemeModeProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseColorScheme.mockReturnValue('light');
  });

  it('follows the system scheme until a mode is saved', async () => {
    mockUseColorScheme.mockReturnValue('dark');
    const storage = createStorage(null);

    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    await waitFor(() => expect(applyColorScheme).toHaveBeenCalledWith(null));
    expect(result.current.mode).toBe('dark');
  });

  it('on web shows light until the saved mode is read, then follows the system', async () => {
    mockUseColorScheme.mockReturnValue('dark');
    jest.replaceProperty(Platform, 'OS', 'web');
    let resolveRead: (mode: ThemeMode | null) => void = () => undefined;
    const storage: ThemeModeStorage = {
      read: () => new Promise((resolve) => (resolveRead = resolve)),
      write: jest.fn(),
    };

    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    expect(result.current.mode).toBe('light');
    await act(async () => resolveRead(null));
    expect(result.current.mode).toBe('dark');
    jest.restoreAllMocks();
  });

  it('loads the saved mode and applies it to the platform', async () => {
    const storage = createStorage('dark');

    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    await waitFor(() => expect(result.current.mode).toBe('dark'));
    expect(applyColorScheme).toHaveBeenCalledWith('dark');
  });

  it('does not apply anything before the saved mode is read', async () => {
    const storage: ThemeModeStorage = {
      read: () => new Promise(() => undefined),
      write: jest.fn(),
    };

    await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    expect(applyColorScheme).not.toHaveBeenCalled();
  });

  it('falls back to the system scheme when reading fails', async () => {
    mockUseColorScheme.mockReturnValue('dark');
    const storage: ThemeModeStorage = {
      read: () => Promise.reject(new Error('unavailable')),
      write: jest.fn(),
    };

    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    await waitFor(() => expect(applyColorScheme).toHaveBeenCalledWith(null));
    expect(result.current.mode).toBe('dark');
  });

  it('toggles to the opposite mode, applies it and saves it', async () => {
    const storage = createStorage('light');
    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });
    await waitFor(() => expect(applyColorScheme).toHaveBeenCalledWith('light'));

    await act(async () => result.current.toggleMode());

    expect(result.current.mode).toBe('dark');
    expect(storage.write).toHaveBeenCalledWith('dark');
    await waitFor(() => expect(applyColorScheme).toHaveBeenLastCalledWith('dark'));
  });

  it('toggles from the system scheme when nothing was saved', async () => {
    mockUseColorScheme.mockReturnValue('dark');
    const storage = createStorage(null);
    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });
    await waitFor(() => expect(applyColorScheme).toHaveBeenCalledWith(null));

    await act(async () => result.current.toggleMode());

    expect(result.current.mode).toBe('light');
    expect(storage.write).toHaveBeenCalledWith('light');
  });

  it('keeps the chosen mode when saving it fails', async () => {
    const storage: ThemeModeStorage = {
      read: () => null,
      write: () => Promise.reject(new Error('disk full')),
    };
    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    await act(async () => result.current.setMode('dark'));

    expect(result.current.mode).toBe('dark');
  });

  it('keeps a choice made before the saved mode is read', async () => {
    let resolveRead: (mode: ThemeMode | null) => void = () => undefined;
    const storage: ThemeModeStorage = {
      read: () => new Promise<ThemeMode | null>((resolve) => (resolveRead = resolve)),
      write: jest.fn(),
    };
    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    await act(async () => result.current.setMode('dark'));
    await act(async () => resolveRead('light'));

    expect(result.current.mode).toBe('dark');
  });

  it('keeps the chosen mode when saving it throws synchronously', async () => {
    const storage: ThemeModeStorage = {
      read: () => null,
      write: () => {
        throw new Error('storage unavailable');
      },
    };
    const { result } = await renderHook(() => useThemeMode(), { wrapper: createWrapper(storage) });

    await act(async () => result.current.setMode('dark'));

    expect(result.current.mode).toBe('dark');
  });

  it('drives useThemeColor so hex colours match the chosen mode', async () => {
    mockUseColorScheme.mockReturnValue('light');
    const storage = createStorage('dark');

    const { result } = await renderHook(() => useThemeColor('primary'), {
      wrapper: createWrapper(storage),
    });

    await waitFor(() => expect(result.current).toBe(darkColors.primary));
    expect(result.current).not.toBe(lightColors.primary);
  });
});

describe('useThemeMode', () => {
  it('throws a helpful error outside a provider', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(renderHook(() => useThemeMode())).rejects.toThrow(
      'useThemeMode must be used inside a ThemeModeProvider.'
    );

    consoleError.mockRestore();
  });
});

describe('ThemeToggle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseColorScheme.mockReturnValue('light');
  });

  it('describes the action and switches the mode when pressed', async () => {
    const storage = createStorage('light');
    await render(<ThemeToggle />, { wrapper: createWrapper(storage) });

    await fireEvent.press(await screen.findByRole('button', { name: 'Switch to dark theme' }));

    expect(await screen.findByRole('button', { name: 'Switch to light theme' })).toBeOnTheScreen();
    expect(storage.write).toHaveBeenCalledWith('dark');
  });
});
