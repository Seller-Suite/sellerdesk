import { createInboxRefreshCoordinator } from '@/inbox/lifecycle/coordinator';
import { createInboxLifecyclePort } from '@/inbox/lifecycle/port';
import { reconcileFirstPage } from '@/inbox/lifecycle/utils';

function proof(initial: boolean | undefined) {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(value: boolean | undefined) {
      current = value;
      listeners.forEach((listener) => listener());
    },
    count: () => listeners.size,
  };
}

async function tick(ms: number) {
  await jest.advanceTimersByTimeAsync(ms);
}

function setup(initial: boolean | undefined) {
  const network = proof(initial);
  const appVisible = proof(true);
  const routeFocused = proof(true);
  const port = createInboxLifecyclePort({ network, appVisible, routeFocused });
  let open = true;
  const coordinator = createInboxRefreshCoordinator(port, () => open);
  const target = { refresh: jest.fn(async (): Promise<void> => undefined), cancel: jest.fn() };
  const unregister = coordinator.register(target);
  coordinator.start();
  return {
    network,
    appVisible,
    routeFocused,
    coordinator,
    target,
    unregister,
    deny: () => {
      open = false;
      coordinator.sync();
    },
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('polls exactly every 20 seconds only while currently visible and online, without a duplicate mount refresh', async () => {
  const s = setup(true);
  await tick(19_999);
  expect(s.target.refresh).not.toHaveBeenCalled();
  await tick(1);
  expect(s.target.refresh).toHaveBeenCalledTimes(1);
  s.appVisible.set(false);
  await tick(60_000);
  expect(s.target.refresh).toHaveBeenCalledTimes(1);
  s.appVisible.set(true);
  await tick(0);
  expect(s.target.refresh).toHaveBeenCalledTimes(2);
  s.routeFocused.set(false);
  s.network.set(false);
  s.routeFocused.set(true);
  await tick(40_000);
  expect(s.target.refresh).toHaveBeenCalledTimes(2);
  s.network.set(true);
  await tick(0);
  expect(s.target.refresh).toHaveBeenCalledTimes(3);
  s.coordinator.stop();
  expect(s.network.count()).toBe(0);
  expect(s.routeFocused.count()).toBe(0);
  expect(s.appVisible.count()).toBe(0);
  await tick(80_000);
  expect(s.target.refresh).toHaveBeenCalledTimes(3);
});

it('fails closed on unknown proof and coalesces foreground, reconnect and retained manual refresh', async () => {
  const s = setup(undefined);
  s.coordinator.requestRefresh();
  await tick(40_000);
  expect(s.target.refresh).not.toHaveBeenCalled();
  s.network.set(true);
  s.coordinator.requestRefresh();
  s.coordinator.requestRefresh();
  await tick(0);
  expect(s.target.refresh).toHaveBeenCalledTimes(1);
  s.deny();
  s.coordinator.requestRefresh();
  await tick(60_000);
  expect(s.target.refresh).toHaveBeenCalledTimes(1);
  s.coordinator.stop();
});

it('does not overlap a held read or revive an old registration after a newer target replaces it', async () => {
  const s = setup(true);
  let release = () => {};
  s.target.refresh.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      })
  );
  await tick(20_000);
  s.coordinator.requestRefresh();
  await tick(40_000);
  expect(s.target.refresh).toHaveBeenCalledTimes(1);
  s.unregister();
  expect(s.target.cancel).toHaveBeenCalled();
  const replacement = { refresh: jest.fn(async (): Promise<void> => undefined), cancel: jest.fn() };
  s.coordinator.register(replacement);
  s.coordinator.requestRefresh();
  await tick(0);
  release();
  await tick(20_000);
  expect(s.target.refresh).toHaveBeenCalledTimes(1);
  expect(replacement.refresh).toHaveBeenCalled();
  s.coordinator.stop();
});

it('retains a matching cursor tail only, never guessing how an opaque changed boundary relates', () => {
  const previous = {
    pages: [
      { cursor: 'a', rows: [1] },
      { cursor: 'b', rows: [2] },
    ],
    pageParams: [undefined, 'a'],
  };
  type Page = { cursor: string | null; rows: number[] };
  expect(reconcileFirstPage<Page>({ cursor: 'a', rows: [3] }, previous)).toEqual({
    pages: [{ cursor: 'a', rows: [3] }, previous.pages[1]],
    pageParams: previous.pageParams,
  });
  expect(reconcileFirstPage<Page>({ cursor: 'x', rows: [3] }, previous)).toEqual({
    pages: [{ cursor: 'x', rows: [3] }],
    pageParams: [undefined],
  });
  expect(reconcileFirstPage<Page>({ cursor: null, rows: [3] }, previous)).toEqual({
    pages: [{ cursor: null, rows: [3] }],
    pageParams: [undefined],
  });
});
