import { useCallback, useState } from 'react';

import type { CopyText } from './types';

export type CopyOutcome = 'idle' | 'copied' | 'failed';

/** Wraps a clipboard write and remembers whether the last attempt worked, so the seller sees the result. */
export function useCopyFeedback(copyText: CopyText) {
  const [outcome, setOutcome] = useState<CopyOutcome>('idle');

  /** Copies the text and records success or failure; a failure never throws into the screen. */
  const copy = useCallback(
    async (text: string) => {
      try {
        await copyText(text);
        setOutcome('copied');
      } catch {
        setOutcome('failed');
      }
    },
    [copyText]
  );

  return { outcome, copy };
}
