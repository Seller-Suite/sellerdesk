import type { TemplateSelection } from '@repo/contracts';

/** The channel the chooser was opened for; templates exist only for WhatsApp. */
export type TemplateChooserChannel = { id: string; type: 'whatsapp' | 'instagram' };

/** Server reply-window state of the conversation, used only to explain why a template is wanted. */
export type TemplateWindowState = 'open' | 'closing_soon' | 'expired';

/**
 * Who opened the chooser and for what: the consumer that registered the callback, the conversation the template
 * is meant for, and this particular opening. Any change makes a new visit, so a pick, a check in flight or a
 * callback of one opening can never reach another conversation or consumer on the same channel.
 */
export type TemplateChooserTarget = {
  consumerId: string;
  conversationId: string;
  openingId: string;
};

/** Receives a verified template identity together with the target it was verified for. */
export type TemplateSelectionHandler = (
  selection: TemplateSelection,
  target: TemplateChooserTarget
) => void;

/**
 * The signed-in user, session, workspace and permissions come from the app's own session and workspace
 * context, never from props, so a caller cannot hand the chooser a stale or foreign identity.
 */
export type TemplateChooserProps = {
  isOpen: boolean;
  onClose: () => void;
  channel: TemplateChooserChannel;
  target: TemplateChooserTarget;
  windowState?: TemplateWindowState;
  /**
   * Called with the template identity and the target only after the template was re-read from the server and
   * is still approved, unchanged and sendable on a connected channel for the current visit. Only the latest
   * callback of the still-current opening is ever called; one from an earlier render, opening, conversation or
   * consumer is never reached. The chooser never sends or fills parameters.
   */
  onSelect: TemplateSelectionHandler;
  topInset?: number;
  bottomInset?: number;
};
