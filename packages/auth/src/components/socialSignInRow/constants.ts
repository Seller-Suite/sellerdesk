import type { SocialProvider } from '@repo/contracts';

// Brand colours of the Google mark; the provider's brand guidelines fix these values, so they are not design tokens.
export const GOOGLE_BLUE = '#4285F4';
export const GOOGLE_GREEN = '#34A853';
export const GOOGLE_YELLOW = '#FBBC05';
export const GOOGLE_RED = '#EA4335';

// Brand colour of the Facebook mark, fixed by its brand guidelines.
export const FACEBOOK_BLUE = '#1877F2';

// Paths of the Google "G" mark on its 18 by 18 viewBox, one per brand colour.
export const GOOGLE_PATH_BLUE =
  'M17.64 9.2045c0-.6382-.0573-1.2518-.1636-1.8409H9v3.4814h4.8436c-.2086 1.125-.8427 2.0782-1.7959 2.7164v2.2582h2.9087c1.7018-1.5668 2.6836-3.874 2.6836-6.615z';
export const GOOGLE_PATH_GREEN =
  'M9 18c2.43 0 4.4673-.8059 5.9564-2.1805l-2.9087-2.2582c-.8059.54-1.8368.859-3.0477.859-2.344 0-4.3282-1.5831-5.036-3.7104H.9574v2.3318C2.4382 15.9832 5.4818 18 9 18z';
export const GOOGLE_PATH_YELLOW =
  'M3.964 10.71c-.18-.54-.2823-1.1168-.2823-1.71s.1023-1.17.2823-1.71V4.9582H.9574C.3477 6.1732 0 7.5477 0 9s.3477 2.8268.9574 4.0418L3.964 10.71z';
export const GOOGLE_PATH_RED =
  'M9 3.5795c1.3214 0 2.5077.4541 3.4405 1.346l2.5813-2.5814C13.4632.8918 11.426 0 9 0 5.4818 0 2.4382 2.0168.9574 4.9582L3.964 7.29C4.6718 5.1627 6.6559 3.5795 9 3.5795z';

// Path of the Facebook "f" mark on its 24 by 24 viewBox.
export const FACEBOOK_PATH =
  'M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z';

/** Visible label for each provider button. */
export const SOCIAL_PROVIDER_LABELS: Record<SocialProvider, string> = {
  google: 'Google',
  facebook: 'Facebook',
};

/** Divider label between the provider buttons and the email form. */
export const SOCIAL_DIVIDER_LABEL = 'or continue with email';
