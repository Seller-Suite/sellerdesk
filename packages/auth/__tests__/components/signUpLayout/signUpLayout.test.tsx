import { Text } from '@repo/ui';
import { render, screen } from '@testing-library/react-native';

import { AUTH_LAYOUT_BODY_CLASSES } from '../../../src/components/authLayout/constants';
import { SignUpLayout } from '../../../src/components/signUpLayout';
import { SIGN_UP_SCREEN_CONTENT, type SignUpContentKey } from '../../../src/screens/constants';

const VALIDATION_CONTENT = SIGN_UP_SCREEN_CONTENT.signUpValidation;

/** Splits a class string into its tokens so assertions match whole classes, not substrings. */
function classTokens(className: string): string[] {
  return className.split(' ');
}

describe('SignUpLayout', () => {
  it('renders the intro panel and the form children, with no insight card under the form', async () => {
    await render(
      <SignUpLayout intro={VALIDATION_CONTENT.intro}>
        <Text>Form child</Text>
      </SignUpLayout>
    );

    expect(screen.getByTestId('sign-up-intro')).toBeOnTheScreen();
    expect(screen.getByText('Form child')).toBeOnTheScreen();
    expect(screen.queryByTestId(/insight/)).toBeNull();
  });

  it.each(Object.keys(SIGN_UP_SCREEN_CONTENT) as SignUpContentKey[])(
    'renders the %s frame with no insight card below the form',
    async (frame) => {
      await render(
        <SignUpLayout intro={SIGN_UP_SCREEN_CONTENT[frame].intro}>
          <Text>Form child</Text>
        </SignUpLayout>
      );

      expect(screen.getByText('Form child')).toBeOnTheScreen();
      expect(screen.queryByTestId(/insight/)).toBeNull();
    }
  );

  it('centres the form in the shared auth body, which fills the page below lg', async () => {
    await render(
      <SignUpLayout intro={VALIDATION_CONTENT.intro}>
        <Text>Form child</Text>
      </SignUpLayout>
    );

    expect(screen.getByTestId('sign-up-layout-body').props.className).toBe(
      AUTH_LAYOUT_BODY_CLASSES
    );
    expect(classTokens(AUTH_LAYOUT_BODY_CLASSES)).toEqual(
      expect.arrayContaining(['grow', 'justify-center'])
    );
  });

  it('gives the form column 24px sides and top and bottom, with no hard-coded bottom padding below lg', async () => {
    await render(
      <SignUpLayout intro={VALIDATION_CONTENT.intro}>
        <Text>Form child</Text>
      </SignUpLayout>
    );

    const formColumn = classTokens(screen.getByTestId('sign-up-form-column').props.className);
    expect(formColumn).toEqual(expect.arrayContaining(['px-6', 'pt-6', 'pb-6']));
    expect(formColumn).not.toContain('justify-between');
    expect(formColumn.filter((token) => /^pb-(?!6$)/.test(token))).toEqual([]);
    expect(screen.getByTestId('sign-up-form-column')).toHaveProp(
      'className',
      'w-full px-6 pt-6 pb-6 lg:flex-1 lg:items-center lg:justify-center lg:px-0 lg:pt-0 lg:pb-0 xl:px-8'
    );
  });

  it('removes the top and bottom padding at the desktop breakpoint', async () => {
    await render(
      <SignUpLayout intro={VALIDATION_CONTENT.intro}>
        <Text>Form child</Text>
      </SignUpLayout>
    );

    expect(classTokens(screen.getByTestId('sign-up-form-column').props.className)).toEqual(
      expect.arrayContaining(['lg:pt-0', 'lg:pb-0', 'lg:flex-1', 'lg:justify-center'])
    );
  });
});
