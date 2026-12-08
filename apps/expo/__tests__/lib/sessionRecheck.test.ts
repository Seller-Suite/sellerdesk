import { recheckSession, registerSessionRefetch } from '@/lib/sessionRecheck';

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
