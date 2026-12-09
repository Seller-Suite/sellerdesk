import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Box } from '../box';

import { TOAST_DEFAULT_DURATION_MS, TOAST_ID_PREFIX } from './constants';
import { Toast } from './toast';
import { ToastContext } from './toastContext';
import type { ShowToastOptions, ToastContextValue, ToastEntry } from './types';

export type ToastProviderProps = {
  children: ReactNode;
  /** Space kept free under the toasts, in points, for a floating bar such as the bottom nav; 0 by default. */
  bottomOffset?: number;
};

// Holds the visible toasts, schedules their auto-dismiss, and renders them over the children; mount it once around the app shell.
export function ToastProvider({ children, bottomOffset = 0 }: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const nextIdRef = useRef(0);

  // Removes a toast and cancels its pending auto-dismiss timer.
  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  // Adds a toast, schedules its auto-dismiss and returns its id.
  const showToast = useCallback(
    ({ durationMs = TOAST_DEFAULT_DURATION_MS, message, tone = 'info' }: ShowToastOptions) => {
      nextIdRef.current += 1;
      const id = `${TOAST_ID_PREFIX}${nextIdRef.current}`;
      setToasts((current) => [...current, { id, message, tone }]);
      timersRef.current.set(
        id,
        setTimeout(() => dismissToast(id), durationMs)
      );
      return id;
    },
    [dismissToast]
  );

  // Clears every pending timer when the provider unmounts, so no timer fires after the tree is gone.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const contextValue = useMemo<ToastContextValue>(
    () => ({ dismissToast, showToast }),
    [dismissToast, showToast]
  );

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      {toasts.length > 0 ? (
        <Box
          className="absolute inset-x-0 bottom-0 items-center gap-2 p-4"
          pointerEvents="box-none"
          style={{ marginBottom: bottomOffset }}
        >
          {toasts.map((toast) => (
            <Toast
              key={toast.id}
              message={toast.message}
              onDismiss={() => dismissToast(toast.id)}
              tone={toast.tone}
            />
          ))}
        </Box>
      ) : null}
    </ToastContext.Provider>
  );
}
