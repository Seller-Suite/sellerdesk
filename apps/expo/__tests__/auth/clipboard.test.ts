import * as Clipboard from 'expo-clipboard';

import { createPasteFromClipboard, pasteFromClipboard } from '@/auth/clipboard';

jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(),
}));

describe('createPasteFromClipboard', () => {
  beforeEach(() => {
    jest.mocked(Clipboard.getStringAsync).mockReset();
  });

  it('is not offered on web, where clipboard reads need a browser prompt', () => {
    expect(createPasteFromClipboard('web')).toBeUndefined();
  });

  it('returns the trimmed clipboard text on native', async () => {
    jest.mocked(Clipboard.getStringAsync).mockResolvedValue('  012345\n');
    const readClipboard = createPasteFromClipboard('android');

    await expect(readClipboard?.()).resolves.toBe('012345');
  });

  it('returns undefined when the clipboard is empty', async () => {
    jest.mocked(Clipboard.getStringAsync).mockResolvedValue('   ');
    const readClipboard = createPasteFromClipboard('ios');

    await expect(readClipboard?.()).resolves.toBeUndefined();
  });

  it('returns undefined when the clipboard cannot be read', async () => {
    jest.mocked(Clipboard.getStringAsync).mockRejectedValue(new Error('denied'));
    const readClipboard = createPasteFromClipboard('ios');

    await expect(readClipboard?.()).resolves.toBeUndefined();
  });

  it('exposes a reader for the running platform in the module export', () => {
    expect(pasteFromClipboard).toEqual(expect.any(Function));
  });
});
