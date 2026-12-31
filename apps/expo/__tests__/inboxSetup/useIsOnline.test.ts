import { Platform } from 'react-native';

import { createBrowserConnectionStore, isBrowserOnline } from '@/inboxSetup/useIsOnline';

describe('readiness browser connectivity proof', () => {
  it('does not infer native readiness from browser connectivity', () => {
    expect(Platform.OS).not.toBe('web');
    expect(isBrowserOnline()).toBe(false);
  });

  it('retires an epoch on a batched offline-online event pair', () => {
    let online = true;
    const connection = createBrowserConnectionStore(() => online);
    const before = connection.snapshot();
    expect(connection.isCurrent(before.epoch)).toBe(true);
    online = false;
    connection.onChange();
    online = true;
    connection.onChange();
    expect(connection.isCurrent(before.epoch)).toBe(false);
    expect(connection.isCurrent(connection.snapshot().epoch)).toBe(true);
  });
});
