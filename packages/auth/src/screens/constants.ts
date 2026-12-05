import type { IntroPanelContent } from '../components/introPanel';
import type { SignUpIntroContent } from '../components/signUpLayout/types';

// Visible copy baked into each exported artwork, announced to assistive technology in place of the raster's text.
export const SIGN_IN_ARTWORK_LABEL =
  'SellerDesk. From chat to order. Instagram message: Is the maroon kurta available in M? Reply: Yes, it’s available! Order created for ₹1,299.';
export const VERIFY_EMAIL_INTRO_LABEL =
  'SELLERDESK · CUSTOMER CONTEXT. Better replies start with context. Keep customer details beside every conversation, so your team can reply with the full picture. Know the customer behind every message. Customer context, right where the conversation happens.';
export const ACCOUNT_READY_INTRO_LABEL =
  'SELLERDESK · CHAT TO ORDER. From conversation to conversion. Create an order without leaving the conversation and keep the customer’s next step close at hand. Less switching between chat and commerce. Bring the conversation and the next sale closer together.';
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
  accountReady: {
    intro: { image: 'accountReadyIntro', label: ACCOUNT_READY_INTRO_LABEL },
  },
  codeExpired: {
    intro: {
      eyebrow: 'SELLERDESK · INTERNAL NOTES',
      heading: 'Keep your team on the same page.',
      body: 'Share context in internal notes without sending your team’s discussion to the customer.',
      benefit: {
        title: 'The context your teammates need.',
        body: 'Keep team-only notes alongside the customer conversation.',
      },
      artwork: 'inboxPreview',
    },
  },
  incorrectCode: {
    intro: {
      eyebrow: 'SELLERDESK · TEAM HANDOFFS',
      heading: 'The right chat. The right teammate.',
      body: 'Assign conversations so everyone knows who is taking care of the next reply.',
      benefit: {
        title: 'Clear ownership. Smoother handoffs.',
        body: 'Give every conversation a teammate who knows what’s next.',
      },
      artwork: 'inboxPreview',
    },
  },
  forgotPassword: {
    intro: {
      eyebrow: 'SELLERDESK · FIND YOUR FOCUS',
      heading: 'Less searching.\nMore helping.',
      body: 'Use inbox search to get back to a conversation and spend more time helping the customer.',
      benefit: {
        title: 'Get to the conversation that matters.',
        body: 'Less scrolling through messages. More time for a helpful reply.',
      },
      artwork: 'inboxSearchPreview',
    },
  },
  verifyRecoveryCode: {
    intro: {
      eyebrow: 'SELLERDESK · SMARTER FILTERING',
      heading: 'Focus on what\nneeds you.',
      body: 'Filter your inbox to find the conversations that need your attention and bring more clarity to your day.',
      benefit: {
        title: 'A clearer view of your inbox.',
        body: 'Use filters to make a busy workspace easier to navigate.',
      },
      artwork: 'smarterFilteringPreview',
    },
  },
  resetPassword: {
    intro: {
      eyebrow: 'SELLERDESK · SHARED WORKSPACE',
      heading: 'A shared inbox.\nA clearer handoff.',
      body: 'Bring your team’s customer conversations together in a workspace built for working side by side.',
      benefit: {
        title: 'One place to work, together.',
        body: 'Keep the conversation close, even when the teammate changes.',
      },
      // The Figma inbox screenshot is the same raster in both themes, so it reuses the recovery preview.
      artwork: 'inboxSearchPreview',
    },
  },
  passwordUpdated: {
    intro: {
      eyebrow: 'SELLERDESK · CUSTOMER DETAILS',
      heading: 'Your next reply,\nwith the full picture.',
      body: 'See customer details alongside the conversation, so helpful context stays within reach.',
      benefit: {
        title: 'More context. More thoughtful conversations.',
        body: 'Keep customer information close while you write your reply.',
      },
      artwork: 'inboxSearchPreview',
    },
  },
  tooManyAttempts: {
    intro: {
      eyebrow: 'SELLERDESK · TEAM KNOWLEDGE',
      heading: 'Make every reply more informed.',
      body: 'Bring internal notes into your team’s workflow so useful context is there for the next teammate.',
      benefit: {
        title: 'Keep knowledge with the conversation.',
        body: 'Share the details your team needs, without repeating the story.',
      },
      artwork: 'inboxPreview',
    },
  },
} satisfies Record<string, AuthScreenContent>;

/** Frame keys for the verify-email page: the default form and the expired, incorrect and throttled states. */
export type VerifyEmailContentKey =
  | 'verifyEmail'
  | 'verifyEmailCodeExpired'
  | 'verifyEmailIncorrectCode'
  | 'verifyEmailTooManyAttempts';

/** Sign-up frame content: the intro copy for the frame. */
export type SignUpFrameContent = {
  intro: SignUpIntroContent;
};

/** Sign-up intro copy per Figma frame. */
export const SIGN_UP_SCREEN_CONTENT = {
  signUpCreate: {
    intro: {
      eyebrow: 'SELLERDESK · YOUR BUSINESS, CONNECTED',
      heading: 'One inbox.\nEvery customer.',
      body: 'Bring conversations from your customer channels into one calm, shared workspace.',
      benefit: {
        title: 'Less switching. More meaningful replies.',
        body: 'A single place for your team, your customers and your next sale.',
      },
    },
  },
  signUpValidation: {
    intro: {
      eyebrow: 'SELLERDESK · INBOX SEARCH',
      heading: 'Find the right\nconversation.',
      body: 'Search your inbox to get back to the customer conversation you need, without the endless scrolling.',
      benefit: {
        title: 'Spend less time looking.',
        body: 'Find the conversation, then focus on the next reply.',
      },
    },
  },
  signUpEmailRegistered: {
    intro: {
      eyebrow: 'SELLERDESK · CUSTOMER CONTINUITY',
      heading: 'Pick up where\nyou left off.',
      body: 'Keep customer context close at hand so every conversation starts with a clearer picture.',
      benefit: {
        title: 'A familiar customer. A more informed reply.',
        body: 'Keep customer details alongside the conversation.',
      },
    },
  },
  signUpConnectionInterrupted: {
    intro: {
      eyebrow: 'SELLERDESK · YOUR CONNECTED WORKSPACE',
      heading: 'One workspace\nfor your team.',
      body: 'Keep conversations, customer context and orders close together in a shared place to work.',
      benefit: {
        title: 'A more connected way to work.',
        body: 'Bring your team, your conversations and your customers together.',
      },
    },
  },
} satisfies Record<string, SignUpFrameContent>;

/** Key of a sign-up frame in SIGN_UP_SCREEN_CONTENT. */
export type SignUpContentKey = keyof typeof SIGN_UP_SCREEN_CONTENT;

/** Key of a Figma frame in AUTH_SCREEN_CONTENT. */
export type AuthContentKey = keyof typeof AUTH_SCREEN_CONTENT;

/** Sign-in copy from the Figma frames; the desktop and native headings differ, and the account line is split for native. */
export const SIGN_IN_COPY = {
  headingWide: 'Sign in to your account',
  headingNarrow: 'Sign in to SellerDesk',
  identifierLabel: 'Email address',
  passwordLabel: 'Password',
  forgotPassword: 'Forgot password?',
  submit: 'Sign in',
  createAccountPrompt: 'Don’t have an account?',
  createAccountAction: 'Create account',
} as const;

/** Sign-up copy; the footer lines are single links that follow the Figma frames. */
export const SIGN_UP_COPY = {
  heading: 'Create your SellerDesk account',
  emailLabel: 'Email address',
  passwordLabel: 'Password',
  passwordHint: 'At least 8 characters, including a letter and number.',
  submit: 'Create account',
  retry: 'Try again',
  dividerLabel: 'or continue with email',
  connectionHeading: 'Let’s try that again',
  connectionBody:
    'Your connection was interrupted while creating your account. Your entries are still here.',
  signInInstead: 'Sign in instead',
  forgotPasswordLine: 'Forgot your password? Reset it',
  alreadyHaveAccountLine: 'Already have an account? Sign in',
  termsPrefix: 'By creating an account, you agree to our',
  termsPrefixCompact: 'I accept the',
  termsOfService: 'Terms of Service',
  privacyPolicy: 'Privacy Policy',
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

/** Verify-recovery-code copy. */
export const VERIFY_RECOVERY_COPY = {
  heading: 'Check your email',
  backLabel: 'Back to forgot password',
  descriptionPrefix: 'If an account exists for',
  descriptionSuffix: 'we’ve sent a 6-digit recovery code.',
  submitLabel: 'Verify recovery code',
} as const;

/** Touch area added around the 19px back link on the recovery screens, so the target reaches 44px. */
export const RECOVERY_BACK_LINK_HIT_SLOP = { top: 12, bottom: 13, left: 8, right: 8 } as const;

/** Forgot-password copy. */
export const FORGOT_PASSWORD_COPY = {
  heading: 'Forgot your password?',
  backLabel: 'Back to sign in',
  body: 'Enter your email and we’ll send a 6-digit recovery code.',
  emailLabel: 'Email address',
  submit: 'Send recovery code',
  footnote: 'If an account exists, we’ll email a code. Your account details stay private.',
} as const;

/** Reset-password copy. */
export const RESET_PASSWORD_COPY = {
  heading: 'Set a new password',
  backLabel: 'Back to verification',
  body: 'Choose a strong password you haven’t used before.',
  newPasswordLabel: 'New password',
  confirmPasswordLabel: 'Confirm new password',
  passwordHint: 'At least 8 characters, including a letter and number.',
  submit: 'Reset password',
  sessionNote: 'Resetting your password will sign out your other sessions.',
} as const;

/** Account-ready copy. */
export const ACCOUNT_READY_COPY = {
  heading: 'You’re all set',
  body: 'Your email is verified and your SellerDesk account is ready.',
  action: 'Continue to inbox',
} as const;

/** Password-updated copy. */
export const PASSWORD_UPDATED_COPY = {
  heading: 'Password updated',
  body: 'Your password has been changed. Sign in with your new password.',
  action: 'Back to sign in',
  footnote: 'For your security, other sessions have been signed out.',
} as const;
