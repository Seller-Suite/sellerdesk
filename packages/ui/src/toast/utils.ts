import { AccessibilityInfo } from 'react-native';

import { TOAST_IOS_ANNOUNCEMENT_FALLBACK_MS } from './constants';

// What a queue needs from the platform: a way to speak, a way to hear the finished report, and the wait used when no report comes.
export type AnnouncementQueueOptions = {
  announce: (message: string) => void;
  fallbackDelayMs: number;
  subscribeToFinished: (listener: (event: { announcement: string }) => void) => void;
};

// The queue the toast code uses: enqueue adds a message and speaks it at once when nothing else is being read.
export type AnnouncementQueue = {
  enqueue: (message: string) => void;
};

// Builds a queue that speaks one message at a time, so a message is not dropped while another is still being read.
// A message is held until the platform reports it finished, or until the fallback delay passes with no report.
export function createAnnouncementQueue({
  announce,
  fallbackDelayMs,
  subscribeToFinished,
}: AnnouncementQueueOptions): AnnouncementQueue {
  const pendingMessages: string[] = [];
  let speakingMessage: string | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  let isSubscribed = false;

  // Speaks the next held message, or goes idle when none is waiting; each spoken message gets its own fallback timer.
  function speakNext(): void {
    clearTimeout(fallbackTimer);
    fallbackTimer = undefined;

    const nextMessage = pendingMessages.shift();
    speakingMessage = nextMessage ?? null;
    if (nextMessage === undefined) return;

    announce(nextMessage);
    fallbackTimer = setTimeout(speakNext, fallbackDelayMs);
  }

  // Moves on when the platform reports that the message being read has finished; reports for any other message are ignored.
  function handleFinished(event: { announcement: string }): void {
    if (speakingMessage === null || event.announcement !== speakingMessage) return;
    speakNext();
  }

  return {
    // Adds a message to the queue, subscribing to finished reports on first use, and speaks it at once when the queue is idle.
    enqueue(message: string): void {
      if (!isSubscribed) {
        subscribeToFinished(handleFinished);
        isSubscribed = true;
      }

      pendingMessages.push(message);
      if (speakingMessage === null) speakNext();
    },
  };
}

// Shared iOS queue: VoiceOver reads one announcement at a time, and iOS drops an announcement made while another is being read.
const iosAnnouncementQueue = createAnnouncementQueue({
  // Speaks one message through VoiceOver; the queue calls this only when nothing else is being read.
  announce: (message) => {
    AccessibilityInfo.announceForAccessibility(message);
  },
  fallbackDelayMs: TOAST_IOS_ANNOUNCEMENT_FALLBACK_MS,
  subscribeToFinished: (listener) => {
    // The subscription lasts for the life of the app, so it is never removed.
    AccessibilityInfo.addEventListener('announcementFinished', listener);
  },
});

// Queues a toast message for VoiceOver on iOS, where the toast's live region is not announced.
export function queueIosAnnouncement(message: string): void {
  iosAnnouncementQueue.enqueue(message);
}
