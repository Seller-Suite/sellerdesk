import {
  captureSessionRecheck,
  recheckSession,
  registerSessionRefetch,
} from '@/lib/sessionRecheck';

describe('sessionRecheck', () => {
  it('does nothing when no refetch is registered', async () => {
    await expect(recheckSession()).resolves.toBeUndefined();
  });

  it('calls the registered refetch and stops after cleanup', async () => {
    const refetch = jest.fn();
    const unregister = registerSessionRefetch(refetch);

    await recheckSession();
    unregister();
    await recheckSession();

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer registration when an older one is cleaned up late', async () => {
    const older = jest.fn();
    const newer = jest.fn();
    const unregisterOlder = registerSessionRefetch(older);
    const unregisterNewer = registerSessionRefetch(newer);

    unregisterOlder();
    await recheckSession();
    unregisterNewer();

    expect(older).not.toHaveBeenCalled();
    expect(newer).toHaveBeenCalledTimes(1);
  });
});

describe('session recheck visit fencing', () => {
  it('does not unregister a newer visit reusing the same callback', async () => {
    const fn = jest.fn();
    const older = registerSessionRefetch(fn);
    const newer = registerSessionRefetch(fn);
    older();
    await recheckSession();
    newer();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not let old completion retire the next registration', async () => {
    let complete!: () => void;
    const older = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        })
    );
    const unOlder = registerSessionRefetch(older);
    const first = recheckSession();
    await Promise.resolve();
    expect(older).toHaveBeenCalledTimes(1);
    const newer = jest.fn();
    const unNewer = registerSessionRefetch(newer);
    unOlder();
    await recheckSession();
    complete();
    await first;
    await recheckSession();
    unNewer();
    expect(newer).toHaveBeenCalledTimes(2);
  });
});

it('never dispatches a captured 401 recheck after its registration was replaced', async () => {
  const old = jest.fn();
  const next = jest.fn();
  const removeOld = registerSessionRefetch(old);
  const delayed = captureSessionRecheck();
  const removeNext = registerSessionRefetch(next);
  await delayed();
  removeOld();
  removeNext();
  expect(old).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});

it('keeps capture identity stable for one opening and refuses its retired direct authority', async () => {
  let current = true;
  const refetch = jest.fn();
  const unregister = registerSessionRefetch(refetch, () => current);
  const one = captureSessionRecheck();
  expect(captureSessionRecheck()).toBe(one);
  current = false;
  await one();
  expect(refetch).not.toHaveBeenCalled();
  unregister();
});
