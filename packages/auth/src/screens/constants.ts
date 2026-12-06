import type { IntroPanelContent } from '../components/introPanel';

// Visible copy baked into each exported artwork, announced to assistive technology in place of the raster's text.
export const SIGN_IN_ARTWORK_LABEL =
  'SellerDesk. From chat to order. Instagram message: Is the maroon kurta available in M? Reply: Yes, it’s available! Order created for ₹1,299.';
export const VERIFY_EMAIL_INTRO_LABEL =
  'SELLERDESK · CUSTOMER CONTEXT. Better replies start with context. Keep customer details beside every conversation, so your team can reply with the full picture. Know the customer behind every message. Customer context, right where the conversation happens.';
export const CODE_EXPIRED_INTRO_LABEL =
  'SELLERDESK · INTERNAL NOTES. Keep your team on the same page. Share context in internal notes without sending your team’s discussion to the customer. The context your teammates need. Keep team-only notes alongside the customer conversation.';
export const INCORRECT_CODE_INTRO_LABEL =
  'SELLERDESK · TEAM HANDOFFS. The right chat. The right teammate. Assign conversations so everyone knows who is taking care of the next reply. Clear ownership. Smoother handoffs. Give every conversation a teammate who knows what’s next.';
export const TOO_MANY_ATTEMPTS_INTRO_LABEL =
  'SELLERDESK · TEAM KNOWLEDGE. Make every reply more informed. Bring internal notes into your team’s workflow so useful context is there for the next teammate. Keep knowledge with the conversation. Share the details your team needs, without repeating the story.';

/** Intro copy for one Figma frame; each state of a screen can show its own panel. */
export type AuthScreenContent = {
  intro: IntroPanelContent;
};

/** Intro copy keyed by Figma frame, which is how the layout chooses the panel for each state. */
export const AUTH_SCREEN_CONTENT = {
  signIn: {
    intro: { image: 'signInIntro', label: SIGN_IN_ARTWORK_LABEL },
  },
  // Email verification frames: each intro is the Figma frame exported per theme, with its copy included.
  verifyEmail: {
    intro: { image: 'verifyEmailIntro', label: VERIFY_EMAIL_INTRO_LABEL },
  },
  verifyEmailCodeExpired: {
    intro: { image: 'codeExpiredIntro', label: CODE_EXPIRED_INTRO_LABEL },
  },
  verifyEmailIncorrectCode: {
    intro: { image: 'incorrectCodeIntro', label: INCORRECT_CODE_INTRO_LABEL },
  },
  verifyEmailTooManyAttempts: {
    intro: { image: 'tooManyAttemptsIntro', label: TOO_MANY_ATTEMPTS_INTRO_LABEL },
  },
} satisfies Record<string, AuthScreenContent>;

/** Frame keys for the verify-email page: the default form and the expired, incorrect and throttled states. */
export type VerifyEmailContentKey =
  | 'verifyEmail'
  | 'verifyEmailCodeExpired'
  | 'verifyEmailIncorrectCode'
  | 'verifyEmailTooManyAttempts';

/** Copy for the shared email-code entry flow. */
export const SIGN_IN_COPY = {
  heading: 'Continue to SellerDesk',
  emailLabel: 'Email address',
  sendCode: 'Send code',
  changeEmail: 'Change email',
  codeHeading: 'Enter your sign-in code',
  submitCode: 'Continue',
} as const;

/** Verify-email copy. */
export const VERIFY_EMAIL_COPY = {
  heading: 'Check your email',
  backLabel: 'Back to sign up',
  descriptionPrefix: 'We sent a 6-digit code to',
  /** Replaces descriptionPrefix while the arrival code has not been sent, so the screen never claims a send that failed. */
  descriptionFailedPrefix: 'We couldn’t send a 6-digit code to',
  submitLabel: 'Verify email',
} as const;

/** Auth frame keys used by the responsive layout. */
export type AuthContentKey = keyof typeof AUTH_SCREEN_CONTENT;
