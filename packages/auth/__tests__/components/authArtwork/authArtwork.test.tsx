import { render, screen } from '@testing-library/react-native';
import type { ColorSchemeName } from 'react-native';

import { AuthArtwork } from '../../../src/components/authArtwork';
import type { AuthArtworkKey } from '../../../src/components/authArtwork/types';

const mockUseColorScheme = jest.fn<ColorSchemeName | null, []>();

// Replaces the native colour scheme hook so each test can choose the light or dark image.
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockUseColorScheme(),
}));

// Asset file each artwork key draws in each scheme; the serialised tree carries the file name.
const EXPECTED_ASSET_FILE: Record<AuthArtworkKey, Record<'light' | 'dark', string>> = {
  signInIntro: { light: 'signInIntroLight.png', dark: 'signInIntroDark.jpg' },
  signUpInboxPreview: { light: 'signUpInboxPreview.png', dark: 'signUpInboxPreview.png' },
  // The inbox previews share one screenshot file because the exported images are byte-identical.
  inboxSearchPreview: { light: 'signUpInboxPreview.png', dark: 'signUpInboxPreview.png' },
  smarterFilteringPreview: { light: 'signUpInboxPreview.png', dark: 'signUpInboxPreview.png' },
  verifyEmailIntro: { light: 'verifyEmailIntroLight.png', dark: 'verifyEmailIntroDark.png' },
  accountReadyIntro: { light: 'accountReadyIntroLight.png', dark: 'accountReadyIntroDark.png' },
  codeExpiredIntro: { light: 'codeExpiredIntroLight.png', dark: 'codeExpiredIntroDark.png' },
  incorrectCodeIntro: { light: 'incorrectCodeIntroLight.png', dark: 'incorrectCodeIntroDark.png' },
  tooManyAttemptsIntro: {
    light: 'tooManyAttemptsIntroLight.png',
    dark: 'tooManyAttemptsIntroDark.png',
  },
};

describe('AuthArtwork', () => {
  it.each<[AuthArtworkKey, 'light' | 'dark']>([
    ['signInIntro', 'light'],
    ['signInIntro', 'dark'],
    ['signUpInboxPreview', 'light'],
    ['signUpInboxPreview', 'dark'],
    ['verifyEmailIntro', 'light'],
    ['verifyEmailIntro', 'dark'],
    ['accountReadyIntro', 'light'],
    ['accountReadyIntro', 'dark'],
    ['codeExpiredIntro', 'light'],
    ['codeExpiredIntro', 'dark'],
    ['incorrectCodeIntro', 'light'],
    ['incorrectCodeIntro', 'dark'],
    ['tooManyAttemptsIntro', 'light'],
    ['tooManyAttemptsIntro', 'dark'],
  ])('shows the %s artwork in the %s image', async (artwork, scheme) => {
    mockUseColorScheme.mockReturnValue(scheme);

    await render(<AuthArtwork artwork={artwork} />);

    expect(JSON.stringify(screen.toJSON())).toContain(EXPECTED_ASSET_FILE[artwork][scheme]);
  });

  it('is decorative and hidden from assistive technology', async () => {
    mockUseColorScheme.mockReturnValue('light');

    await render(<AuthArtwork artwork="signInIntro" />);

    expect(screen.toJSON()).toMatchObject({ props: { accessible: false } });
  });

  it('announces the visible copy it contains as an image', async () => {
    mockUseColorScheme.mockReturnValue('light');
    const label = 'From chat to order.';

    await render(<AuthArtwork artwork="signInIntro" label={label} />);

    expect(screen.toJSON()).toMatchObject({
      props: { accessible: true, accessibilityLabel: label, accessibilityRole: 'image' },
    });
  });
});
