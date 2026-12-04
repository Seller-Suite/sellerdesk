import { useCallback, useEffect, useState } from 'react';

/** Countdown state: whole seconds left, whether it is still running, and an action that starts it again. */
export type Countdown = {
  remainingSeconds: number;
  isRunning: boolean;
  restart: (seconds?: number) => void;
};

const TICK_MILLISECONDS = 1000;

/** Counts down whole seconds once per second and stops at zero; restart begins a new countdown from the given or initial length. */
export function useCountdown(initialSeconds: number): Countdown {
  const [remainingSeconds, setRemainingSeconds] = useState(initialSeconds);
  const [runId, setRunId] = useState(0);
  const isRunning = remainingSeconds > 0;

  // Ticks the countdown while it runs; the interval is cleared when it stops, restarts or unmounts.
  useEffect(() => {
    if (!isRunning) return undefined;
    const intervalId = setInterval(() => {
      setRemainingSeconds((seconds) => Math.max(0, seconds - 1));
    }, TICK_MILLISECONDS);
    return () => clearInterval(intervalId);
  }, [isRunning, runId]);

  // Sets a new starting value and bumps the run id so the interval is reset even while a countdown is running.
  const restart = useCallback(
    (seconds: number = initialSeconds) => {
      setRemainingSeconds(seconds);
      setRunId((currentRunId) => currentRunId + 1);
    },
    [initialSeconds]
  );

  return { remainingSeconds, isRunning, restart };
}
