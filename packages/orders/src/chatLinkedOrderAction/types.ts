import type { ReactNode } from 'react';

import type {
  ChatLinkedHostView,
  ChatLinkedLaunchResult,
  ChatLinkSeam,
} from '../chatLinkedOrderHost/types';

// Everything the action UI may render. The seam exists only once the launch is ready and stays the same
// object for that whole launch, because the draft screen retires itself if its seam is replaced.
export type ChatLinkedOrderActionState = Readonly<{
  view: ChatLinkedHostView;
  // The opening the guarded manual host must prove an actor for; null while idle, refused or closed.
  openId: string | null;
  seam: ChatLinkSeam | null;
}>;

export type ChatLinkedOrderActionAdapter = {
  // Start one launch from the seller's explicit press on one conversation. Mints its own press proof.
  press(conversationId: string): ChatLinkedLaunchResult;
  // Retire the current launch and every callback bound to it.
  close(): void;
  getState(): ChatLinkedOrderActionState;
  subscribe(listener: () => void): () => void;
};

// What the guarded manual host receives for one opening. It must prove the actor for `openId` first and may
// draw an order draft only once `seam` is present; a draft without the seam must never be shown.
export type ChatLinkedOrderHostSlot = Readonly<{
  openId: string;
  seam: ChatLinkSeam | null;
  onClose: () => void;
}>;

export type ChatLinkedOrderActionProps = {
  adapter: ChatLinkedOrderActionAdapter;
  conversationId: string;
  renderHost: (slot: ChatLinkedOrderHostSlot) => ReactNode;
  // Defaults to the hard-false constant. Tests pass true; nothing in production does yet.
  enabled?: boolean;
};
