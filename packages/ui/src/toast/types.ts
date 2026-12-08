// Toast tones: success and info confirm, warning cautions, and destructive reports a failure (announced assertively).
export type ToastTone = 'success' | 'info' | 'warning' | 'destructive';

// Options for showing a toast; durationMs overrides the default auto-dismiss time.
export type ShowToastOptions = {
  durationMs?: number;
  message: string;
  tone?: ToastTone;
};

// A toast currently on screen, keyed by its id.
export type ToastEntry = {
  id: string;
  message: string;
  tone: ToastTone;
};

// The toast API that useToast returns to callers inside a ToastProvider.
export type ToastContextValue = {
  dismissToast: (id: string) => void;
  showToast: (options: ShowToastOptions) => string;
};
