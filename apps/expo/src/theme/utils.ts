import type { ThemeMode } from '@repo/ui';

// Accepts only the two known modes from storage; anything else means "follow the system".
export function parseThemeMode(value: string | null | undefined): ThemeMode | null {
  return value === 'light' || value === 'dark' ? value : null;
}
