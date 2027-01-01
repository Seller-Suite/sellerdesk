import { onlineManager } from '@tanstack/react-query';
import { Platform } from 'react-native';

import {
  createConnectionProof,
  isBrowserConnectionLive,
} from '@/orders/createOrderEntry/connection';

let browserOnline = true;
let restorePlatform: { restore: () => void } | undefined;

// Present the runtime as a browser (or not) without a DOM; navigator.onLine is the browser's own flag.
function runAs(platform: 'web' | 'ios' | 'android') {
  restorePlatform?.restore();
  restorePlatform = jest.replaceProperty(Platform, 'OS', platform);
}

beforeEach(() => {
  browserOnline = true;
  Object.defineProperty(globalThis.navigator, 'onLine', {
    configurable: true,
    get: () => browserOnline,
  });
  onlineManager.setOnline(true);
  runAs('web');
});
afterEach(() => {
  restorePlatform?.restore();
  restorePlatform = undefined;
  onlineManager.setOnline(true);
});

describe('physical signal by platform', () => {
  it('is live only in a browser that reports itself online', () => {
    expect(isBrowserConnectionLive()).toBe(true);
    browserOnline = false;
    expect(isBrowserConnectionLive()).toBe(false);
    browserOnline = true;
    onlineManager.setOnline(false);
    expect(isBrowserConnectionLive()).toBe(false);
  });

  it.each(['ios', 'android'] as const)(
    'is never live on %s, even though TanStack defaults to online',
    (platform) => {
      runAs(platform);
      expect(onlineManager.isOnline()).toBe(true);
      expect(isBrowserConnectionLive()).toBe(false);
      expect(createConnectionProof().getSnapshot()).toBeNull();
    }
  );
});

describe('generation', () => {
  it('is null while offline and publishes a new generation on every recovery', () => {
    const proof = createConnectionProof();
    const first = proof.getSnapshot();
    expect(first).toEqual(expect.any(Number));
    expect(proof.getSnapshot()).toBe(first);
    browserOnline = false;
    expect(proof.getSnapshot()).toBeNull();
    browserOnline = true;
    const second = proof.getSnapshot();
    expect(second).toEqual(expect.any(Number));
    expect(second).not.toBe(first);
  });

  it('never reuses a generation across repeated outages', () => {
    const proof = createConnectionProof();
    const seen = new Set<number>();
    for (let round = 0; round < 4; round += 1) {
      browserOnline = true;
      seen.add(proof.getSnapshot() as number);
      browserOnline = false;
      proof.getSnapshot();
    }
    expect(seen.size).toBe(4);
  });

  it('records an offline then online flap between two reads, so it cannot look unchanged', () => {
    const proof = createConnectionProof();
    const before = proof.getSnapshot();
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    expect(proof.getSnapshot()).not.toBe(before);
  });

  it('notifies subscribers on a change and stops after unsubscribe', () => {
    const proof = createConnectionProof();
    const notify = jest.fn();
    const stop = proof.subscribe(notify);
    onlineManager.setOnline(false);
    expect(notify).toHaveBeenCalled();
    notify.mockClear();
    stop();
    onlineManager.setOnline(true);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('injected environment', () => {
  it('drives the same generation rules from any signal source', () => {
    let live = false;
    let fire = () => undefined as void;
    const proof = createConnectionProof({
      isLive: () => live,
      listen: (notify) => {
        fire = notify;
        return () => undefined;
      },
    });
    expect(proof.getSnapshot()).toBeNull();
    live = true;
    fire();
    expect(proof.getSnapshot()).toBe(1);
    live = false;
    fire();
    live = true;
    fire();
    expect(proof.getSnapshot()).toBe(2);
  });
});
