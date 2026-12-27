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
  expect(stopHttp).toHaveBeenCalledTimes(1);
  expect(stopDrain).toHaveBeenCalledTimes(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(closeClients).not.toHaveBeenCalled();
  finish();
  await stopping;
  expect(closeClients).toHaveBeenCalledTimes(1);
});
