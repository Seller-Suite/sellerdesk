import { onlineManager } from '@tanstack/react-query';

import { createChannelFocusConnection } from '@/channelConnection/focusConnection';

describe('channel route focus and network generations', () => {
  afterEach(() => onlineManager.setOnline(true));

  it('refuses an initially unfocused route and retires even a batched blur and refocus', () => {
    onlineManager.setOnline(true);
    const source = createChannelFocusConnection(() => true);
    const unsubscribe = source.subscribe(jest.fn());
    expect(source.getSnapshot()).toBeNull();
    source.setFocused(true);
    const opening = source.getSnapshot();
    expect(opening).not.toBeNull();
    source.setFocused(false);
    source.setFocused(true);
    expect(source.getSnapshot()).not.toBe(opening);
    unsubscribe();
  });

  it('retires old browser connectivity on offline and online events before React renders', () => {
    onlineManager.setOnline(true);
    const source = createChannelFocusConnection(() => true);
    const unsubscribe = source.subscribe(jest.fn());
    source.setFocused(true);
    const opening = source.getSnapshot();
    onlineManager.setOnline(false);
    expect(source.getSnapshot()).toBeNull();
    onlineManager.setOnline(true);
    expect(source.getSnapshot()).not.toBe(opening);
    unsubscribe();
  });
});
