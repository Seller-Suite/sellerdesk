import type { ReactNode } from 'react';

// Props of BottomSheet: open state, close callback, the title used as the sheet name, and an optional bottom safe-area inset.
export type BottomSheetProps = {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  closeLabel?: string;
  bottomInset?: number;
};
