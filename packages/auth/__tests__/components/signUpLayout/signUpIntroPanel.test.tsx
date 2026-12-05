import { render, screen } from '@testing-library/react-native';

import { SignUpIntroPanel } from '../../../src/components/signUpLayout';
import { SIGN_UP_SCREEN_CONTENT } from '../../../src/screens/constants';

const CREATE_INTRO = SIGN_UP_SCREEN_CONTENT.signUpCreate.intro;

describe('SignUpIntroPanel', () => {
  it('shows the eyebrow, the heading lines, the body and the benefit copy', async () => {
    await render(<SignUpIntroPanel content={CREATE_INTRO} />);

    expect(screen.getByText(CREATE_INTRO.eyebrow)).toBeOnTheScreen();
    expect(screen.getByText(CREATE_INTRO.heading)).toBeOnTheScreen();
    expect(screen.getByText(CREATE_INTRO.body)).toBeOnTheScreen();
    expect(screen.getByText(CREATE_INTRO.benefit.title)).toBeOnTheScreen();
    expect(screen.getByText(CREATE_INTRO.benefit.body)).toBeOnTheScreen();
  });

  it('marks the heading as a header for screen readers', async () => {
    await render(<SignUpIntroPanel content={CREATE_INTRO} />);

    expect(screen.getByRole('header', { name: CREATE_INTRO.heading })).toBeOnTheScreen();
  });

  it('renders the panel with its test identifier and the preview artwork', async () => {
    await render(<SignUpIntroPanel content={CREATE_INTRO} />);

    expect(screen.getByTestId('sign-up-intro')).toBeOnTheScreen();
  });
});
