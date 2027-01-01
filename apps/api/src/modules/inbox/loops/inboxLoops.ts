import { settleStops } from '../../../shutdown';
import type { OutboxSenderDependencies } from './outboxSender';

type StopLoop = () => Promise<void>;
export type InboxLoopsOptions = {
  loopsEnabled: boolean;
  startDrain: () => StopLoop;
  /** Present only when the outbound sender was explicitly enabled and fully configured. */
  senderDeps?: OutboxSenderDependencies;
  startSender: (deps: OutboxSenderDependencies) => StopLoop;
};

// Decide which inbox loops run: the receive drain follows the loops switch, the sender only its own flag.
export function createInboxLoops({
  loopsEnabled,
  startDrain,
  senderDeps,
  startSender,
}: InboxLoopsOptions) {
  const senderEnabled = loopsEnabled && senderDeps !== undefined;
  return {
    /** Whether new provider sends and retries are accepted; false keeps them off by default. */
    providerSends: senderEnabled,
    // Start the enabled loops and return one stop that waits for every one of them, or nothing.
    start(): StopLoop | undefined {
      if (!loopsEnabled) return undefined;
      const stops = [startDrain()];
      if (senderEnabled) stops.push(startSender(senderDeps));
      let stopping: Promise<void> | undefined;
      return () => (stopping ??= settleStops(stops));
    },
  };
}
