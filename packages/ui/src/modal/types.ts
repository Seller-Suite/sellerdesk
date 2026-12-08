import type { ReactNode } from 'react';

// Props of Modal: open state, close callback, the title used as the dialog name, and optional safe-area insets for full-screen use.
export type ModalProps = {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  closeLabel?: string;
  topInset?: number;
  bottomInset?: number;
};

// Props of ModalBody, the scrollable middle section of a Modal.
export type ModalBodyProps = {
  children: ReactNode;
};

// Props of ModalFooter, the sticky action row at the bottom of a Modal.
export type ModalFooterProps = {
  children: ReactNode;
};
