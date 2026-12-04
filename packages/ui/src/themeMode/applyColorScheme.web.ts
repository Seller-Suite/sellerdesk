import type { ThemeMode } from './types';

// Web: marks <html data-theme> so theme.web.css can override the system dark media query; null removes the override.
export function applyColorScheme(mode: ThemeMode | null): void {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  if (mode) {
    root.dataset.theme = mode;
  } else {
    delete root.dataset.theme;
  }
}
