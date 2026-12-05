import { useCallback, useEffect, useState } from 'react';

/** Countdown state: whole seconds left, whether it is still running, and an action that starts it again. */
export type Countdown = {
  remainingSeconds: number;
  isRunning: boolean;
  restart: (seconds?: number) => void;
};

const TICK_MILLISECONDS = 1000;

/** Whole seconds left until the expiry time, rounded up so a fresh countdown shows its full length and never goes negative. */
function readRemainingSeconds(expiresAtMilliseconds: number, nowMilliseconds: number): number {
  return Math.max(0, Math.ceil((expiresAtMilliseconds - nowMilliseconds) / TICK_MILLISECONDS));
}

/** Counts down whole seconds from a stored expiry time, so late timer callbacks still show the true time left; restart begins a new countdown from the given or initial length. */
export function useCountdown(initialSeconds: number): Countdown {
  const [expiresAtMilliseconds, setExpiresAtMilliseconds] = useState(
    () => Date.now() + initialSeconds * TICK_MILLISECONDS
  );
  const [nowMilliseconds, setNowMilliseconds] = useState(() => Date.now());
  const remainingSeconds = readRemainingSeconds(expiresAtMilliseconds, nowMilliseconds);
  const isRunning = remainingSeconds > 0;

  // Reads the clock once per tick while the countdown runs; the interval is cleared when it stops, restarts or unmounts.
  useEffect(() => {
    if (!isRunning) return undefined;
    const intervalId = setInterval(() => {
      setNowMilliseconds(Date.now());
    }, TICK_MILLISECONDS);
    return () => clearInterval(intervalId);
  }, [expiresAtMilliseconds, isRunning]);

  // Stores a new expiry time from the current clock; the changed expiry resets the interval even while a countdown is running.
  const restart = useCallback(
    (seconds: number = initialSeconds) => {
      const startedAtMilliseconds = Date.now();
      setNowMilliseconds(startedAtMilliseconds);
      setExpiresAtMilliseconds(startedAtMilliseconds + seconds * TICK_MILLISECONDS);
    },
    [initialSeconds]
  );

  return { remainingSeconds, isRunning, restart };
}
