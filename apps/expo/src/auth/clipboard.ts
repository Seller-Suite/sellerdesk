import * as Clipboard from 'expo-clipboard';
import type { PasteFromClipboard } from '@repo/auth';
import { Platform } from 'react-native';

import { PASTE_UNAVAILABLE_PLATFORM } from './constants';

/** Creates a clipboard reader for the platform; returns undefined where paste is not offered. */
export function createPasteFromClipboard(platformOS: string): PasteFromClipboard | undefined {
  if (platformOS === PASTE_UNAVAILABLE_PLATFORM) return undefined;

  return async () => {
    try {
      const text = (await Clipboard.getStringAsync()).trim();
      return text.length > 0 ? text : undefined;
    } catch {
      // A failed read is treated as an empty clipboard, so the code field simply stays as it was.
      return undefined;
    }
  };
}

/** Clipboard reader for the running platform, or undefined on web. */
export const pasteFromClipboard = createPasteFromClipboard(Platform.OS);
