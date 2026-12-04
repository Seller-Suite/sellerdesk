import type { ReactNode } from 'react';

/** Screen-specific copy for the code form: the default heading and description, and the submit label. */
export type CodeEntryCopy = {
  backLabel: string;
  heading: string;
  description: ReactNode;
  submitLabel: string;
};
