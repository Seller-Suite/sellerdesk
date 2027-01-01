import { createShutdown } from '../src/shutdown';

it.each(['http', 'drain'])('keeps clients open while waiting for %s', async (last) => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const stopHttp = jest.fn(() => (last === 'http' ? pending : Promise.resolve()));
  const stopDrain = jest.fn(() => (last === 'drain' ? pending : Promise.resolve()));
  const closeClients = jest.fn(async () => undefined);
  const shutdown = createShutdown(stopHttp, stopDrain, closeClients);
  const stopping = shutdown();
  expect(shutdown()).toBe(stopping);
  await Promise.resolve();
  expect(stopHttp).toHaveBeenCalledTimes(1);
  expect(stopDrain).toHaveBeenCalledTimes(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(closeClients).not.toHaveBeenCalled();
  finish();
  await stopping;
  expect(closeClients).toHaveBeenCalledTimes(1);
});

it.each(['sync', 'async'] as const)(
  'waits for drain and shares shutdown when HTTP stop fails (%s)',
  async (failure) => {
    let finish!: () => void;
    const stopHttp = jest.fn(() => {
      const error = new Error('synthetic private error');
      if (failure === 'sync') throw error;
      return Promise.reject(error);
    });
    const stopDrain = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const closeClients = jest.fn(async () => undefined);
    const shutdown = createShutdown(stopHttp, stopDrain, closeClients);
    const stop = shutdown();
    expect(shutdown()).toBe(stop);
    const observed = jest.fn();
    void stop.catch(observed);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopHttp).toHaveBeenCalledTimes(1);
    expect(stopDrain).toHaveBeenCalledTimes(1);
    expect(observed).not.toHaveBeenCalled();
    expect(closeClients).not.toHaveBeenCalled();
    finish();
    await expect(stop).rejects.toThrow('shutdown_stop_failed');
    expect(closeClients).not.toHaveBeenCalled();
    expect(shutdown()).toBe(stop);
  }
);

it('does not exit before HTTP stops when drain fails', async () => {
  let finish!: () => void;
  const stopHttp = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const stopDrain = jest.fn(async () => {
    throw new Error('synthetic drain failure');
  });
  const closeClients = jest.fn(async () => undefined);
  const stop = createShutdown(stopHttp, stopDrain, closeClients)();
  const observed = jest.fn();
  void stop.catch(observed);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(observed).not.toHaveBeenCalled();
  finish();
  await expect(stop).rejects.toThrow('shutdown_stop_failed');
  expect(closeClients).not.toHaveBeenCalled();
});
