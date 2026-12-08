import { createContext } from 'react';

import type { ToastContextValue } from './types';

// Holds the toast API; null outside a ToastProvider, so useToast can report the missing provider.
export const ToastContext = createContext<ToastContextValue | null>(null);
