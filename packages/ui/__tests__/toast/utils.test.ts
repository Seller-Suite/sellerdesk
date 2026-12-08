import { createAnnouncementQueue } from '../../src/toast/utils';

type FinishedEvent = { announcement: string };
type FinishedListener = (event: FinishedEvent) => void;

// Builds a queue wired to fakes: spoken records each announce call, and finish() sends a finished report through the listener the queue subscribed.
function buildQueue(fallbackDelayMs = 5000) {
  const spoken: string[] = [];
  let finishedListener: FinishedListener | undefined;
  const subscribeToFinished = jest.fn((listener: FinishedListener) => {
    finishedListener = listener;
  });
  const queue = createAnnouncementQueue({
    announce: (message) => {
      spoken.push(message);
    },
    fallbackDelayMs,
    subscribeToFinished,
  });

  return {
    finish: (announcement: string) => finishedListener?.({ announcement }),
    queue,
    spoken,
    subscribeToFinished,
  };
}

describe('createAnnouncementQueue', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('speaks a message at once when nothing is being read', () => {
    const { queue, spoken } = buildQueue();

    queue.enqueue('Order saved');

    expect(spoken).toEqual(['Order saved']);
  });

  it('holds later messages until the one being read has finished', () => {
    const { queue, spoken } = buildQueue();

    queue.enqueue('First');
    queue.enqueue('Second');

    expect(spoken).toEqual(['First']);
  });

  it('speaks the next held message when the one being read reports finished', () => {
    const { finish, queue, spoken } = buildQueue();
    queue.enqueue('First');
    queue.enqueue('Second');

    finish('First');

    expect(spoken).toEqual(['First', 'Second']);
  });

  it('ignores a finished report for a message that is not the one being read', () => {
    const { finish, queue, spoken } = buildQueue();
    queue.enqueue('First');
    queue.enqueue('Second');

    finish('Earlier message');

    expect(spoken).toEqual(['First']);
  });

  it('moves on after the fallback delay when no finished report arrives', () => {
    const { queue, spoken } = buildQueue(5000);
    queue.enqueue('First');
    queue.enqueue('Second');

    jest.advanceTimersByTime(4999);
    expect(spoken).toEqual(['First']);

    jest.advanceTimersByTime(1);
    expect(spoken).toEqual(['First', 'Second']);
  });

  it('restarts the fallback timer for each message, so a finished report does not skip one', () => {
    const { finish, queue, spoken } = buildQueue(5000);
    queue.enqueue('First');
    queue.enqueue('Second');
    queue.enqueue('Third');

    finish('First');
    jest.advanceTimersByTime(4000);

    expect(spoken).toEqual(['First', 'Second']);
  });

  it('speaks a new message straight away once the queue has gone idle', () => {
    const { finish, queue, spoken } = buildQueue();
    queue.enqueue('First');
    finish('First');

    queue.enqueue('Later');

    expect(spoken).toEqual(['First', 'Later']);
  });

  it('subscribes to finished reports once, however many messages are queued', () => {
    const { queue, subscribeToFinished } = buildQueue();

    queue.enqueue('A');
    queue.enqueue('B');
    queue.enqueue('C');

    expect(subscribeToFinished).toHaveBeenCalledTimes(1);
  });
});
