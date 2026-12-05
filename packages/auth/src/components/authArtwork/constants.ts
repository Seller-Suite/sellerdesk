import type { ThemeMode } from '@repo/ui';

import signInIntroDark from '../../../assets/signInIntroDark.jpg';
import signInIntroLight from '../../../assets/signInIntroLight.png';
import signUpInboxPreview from '../../../assets/signUpInboxPreview.png';
import verifyEmailIntroDark from '../../../assets/verifyEmailIntroDark.png';
import verifyEmailIntroLight from '../../../assets/verifyEmailIntroLight.png';
import accountReadyIntroDark from '../../../assets/accountReadyIntroDark.png';
import accountReadyIntroLight from '../../../assets/accountReadyIntroLight.png';
import codeExpiredIntroDark from '../../../assets/codeExpiredIntroDark.png';
import codeExpiredIntroLight from '../../../assets/codeExpiredIntroLight.png';
import incorrectCodeIntroDark from '../../../assets/incorrectCodeIntroDark.png';
import incorrectCodeIntroLight from '../../../assets/incorrectCodeIntroLight.png';
import tooManyAttemptsIntroDark from '../../../assets/tooManyAttemptsIntroDark.png';
import tooManyAttemptsIntroLight from '../../../assets/tooManyAttemptsIntroLight.png';

import type { AuthArtworkKey } from './types';

// Light and dark image for each artwork key; the resolved theme mode picks the image at render time.
// The inbox preview screenshot is byte-identical in both themes and on every preview key, so all of them share one file.
export const AUTH_ARTWORK_SOURCES: Record<AuthArtworkKey, Record<ThemeMode, number>> = {
  signInIntro: { light: signInIntroLight, dark: signInIntroDark },
  signUpInboxPreview: { light: signUpInboxPreview, dark: signUpInboxPreview },
  // Forgot-password and recovery-code previews reuse the same inbox screenshot.
  inboxSearchPreview: { light: signUpInboxPreview, dark: signUpInboxPreview },
  smarterFilteringPreview: { light: signUpInboxPreview, dark: signUpInboxPreview },
  // Verification intro panels: each Figma frame is exported per theme at 2x, with its copy included as in the sign-in intro.
  verifyEmailIntro: { light: verifyEmailIntroLight, dark: verifyEmailIntroDark },
  accountReadyIntro: { light: accountReadyIntroLight, dark: accountReadyIntroDark },
  codeExpiredIntro: { light: codeExpiredIntroLight, dark: codeExpiredIntroDark },
  incorrectCodeIntro: { light: incorrectCodeIntroLight, dark: incorrectCodeIntroDark },
  tooManyAttemptsIntro: { light: tooManyAttemptsIntroLight, dark: tooManyAttemptsIntroDark },
};
