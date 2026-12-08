import { useContext } from 'react';

import { ToastContext } from './toastContext';
import type { ToastContextValue } from './types';

// Returns the show and dismiss functions of the nearest ToastProvider; it throws outside a provider so the missing wrapper is caught early.
export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);

  if (context === null) {
    throw new Error('useToast must be used inside a ToastProvider.');
  }

  return context;
}
