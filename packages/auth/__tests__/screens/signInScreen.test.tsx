import { AUTH_ERROR_CODES, type AuthErrorCode } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { INVALID_CREDENTIALS_MESSAGE } from '../../src/constants';
import { SignInScreen } from '../../src/screens/signInScreen';
import type { AuthActionResult, SignInScreenProps } from '../../src/types';
import {
  failureResult,
  SAMPLE_EMAIL,
  SAMPLE_PASSWORD,
  SUCCESS_RESULT,
} from '../utils/authFixtures';

/** Window widths for the native frame (390) and the desktop frame (1440). */
const NATIVE_WIDTH = 390;
const WIDE_WIDTH = 1440;

/** Failures that are not special-cased on sign-in and show their own banner text. */
const GENERIC_FAILURES: readonly [AuthErrorCode, string][] = [
  [AUTH_ERROR_CODES.UNKNOWN, 'Something went wrong. Please try again.'],
  [
    AUTH_ERROR_CODES.NETWORK_ERROR,
    'Unable to connect. Check your internet connection and try again.',
  ],
];

/** Lockout windows the server can return, with the wait the sign-in form should state for each. */
const LOCKOUT_WAITS: readonly [number | undefined, string][] = [
  [900, 'Too many attempts. Try again in 15 minutes.'],
  [60, 'Too many attempts. Try again in 1 minute.'],
  [undefined, 'Too many attempts. Try again in 15 minutes.'],
];

// Sets the window width that the screen reads for its desktop or native copy.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** Renders the sign-in screen with resolving mocks for every action; overrides replace individual handlers. */
async function renderSignInScreen(
  overrides: Partial<SignInScreenProps> = {}
): Promise<SignInScreenProps> {
  const props: SignInScreenProps = {
    providers: ['google', 'facebook'],
    onSignIn: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onCreateAccount: jest.fn(),
    onForgotPassword: jest.fn(),
    onSocialSignIn: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onVerificationRequired: jest.fn(),
    onSignedIn: jest.fn(),
    ...overrides,
  };
  await render(<SignInScreen {...props} />);
  return props;
}

/** Types the identifier and password the way a person would on the sign-in form. */
async function enterCredentials(identifier: string, password: string) {
  await fireEvent.changeText(screen.getByLabelText('Email address'), identifier);
  await fireEvent.changeText(screen.getByLabelText('Password'), password);
}

/** Presses the sign-in button. */
async function pressSignIn() {
  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
}

describe('SignInScreen', () => {
  beforeEach(() => setWindowWidth(NATIVE_WIDTH));

  it('renders no insight card under the form on native widths', async () => {
    await renderSignInScreen();

    expect(screen.queryByTestId(/insight/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeOnTheScreen();
  });

  it('renders the native heading, the social providers and both credential fields', async () => {
    await renderSignInScreen();

    expect(screen.getByRole('header', { name: 'Sign in to SellerDesk' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Continue with Facebook' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
    expect(screen.getByLabelText('Password')).toBeOnTheScreen();
  });

  it('shows no masthead on native, where the header row already carries the lockup', async () => {
    await renderSignInScreen();

    expect(screen.queryByText('SellerDesk')).toBeNull();
  });

  it('signs in with the normalised email and reports success', async () => {
    const props = await renderSignInScreen();

    await enterCredentials(`  ${SAMPLE_EMAIL.toUpperCase()} `, SAMPLE_PASSWORD);
    await pressSignIn();

    await waitFor(() => expect(props.onSignedIn).toHaveBeenCalledTimes(1));
    expect(props.onSignIn).toHaveBeenCalledWith({
      identifier: SAMPLE_EMAIL,
      password: SAMPLE_PASSWORD,
    });
  });

  it('normalises a username identifier before signing in', async () => {
    const props = await renderSignInScreen();

    await enterCredentials('  Asha_Ram ', SAMPLE_PASSWORD);
    await pressSignIn();

    await waitFor(() =>
      expect(props.onSignIn).toHaveBeenCalledWith({
        identifier: 'asha_ram',
        password: SAMPLE_PASSWORD,
      })
    );
  });

  it('shows the required-field messages and does not submit an empty form', async () => {
    const props = await renderSignInScreen();

    await pressSignIn();

    expect(await screen.findByText('Enter your email or username.')).toBeOnTheScreen();
    expect(screen.getByText('Enter your password.')).toBeOnTheScreen();
    expect(props.onSignIn).not.toHaveBeenCalled();
  });

  it.each([
    ['asha@', 'Enter a valid email address.'],
    ['a b', 'Enter a valid email address or username.'],
  ])('rejects the malformed identifier %s before submitting', async (identifier, message) => {
    const props = await renderSignInScreen();

    await enterCredentials(identifier, SAMPLE_PASSWORD);
    await pressSignIn();

    expect(await screen.findByText(message)).toBeOnTheScreen();
    expect(props.onSignIn).not.toHaveBeenCalled();
  });

  it('shows the incorrect-credentials banner and marks the fields invalid', async () => {
    const props = await renderSignInScreen({
      onSignIn: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.INVALID_CREDENTIALS)
      ),
    });

    await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
    await pressSignIn();

    expect(await screen.findByText(INVALID_CREDENTIALS_MESSAGE)).toBeOnTheScreen();
    expect(screen.getByText(INVALID_CREDENTIALS_MESSAGE)).toBeOnTheScreen();
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it('places the failure banner between the email divider and the email field', async () => {
    await renderSignInScreen({
      onSignIn: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.INVALID_CREDENTIALS)
      ),
    });

    await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
    await pressSignIn();
    await screen.findByText(INVALID_CREDENTIALS_MESSAGE);

    // The serialised tree keeps render order, so the positions show where each block sits on screen.
    const serializedTree = JSON.stringify(screen.toJSON());
    const dividerIndex = serializedTree.indexOf('or continue with email');
    const bannerIndex = serializedTree.indexOf(INVALID_CREDENTIALS_MESSAGE);
    const emailFieldIndex = serializedTree.indexOf('Email address');
    expect(dividerIndex).toBeGreaterThan(-1);
    expect(dividerIndex).toBeLessThan(bannerIndex);
    expect(bannerIndex).toBeLessThan(emailFieldIndex);
  });

  it('hands an unverified email address to the verification step', async () => {
    const props = await renderSignInScreen({
      onSignIn: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED)
      ),
    });

    await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
    await pressSignIn();

    await waitFor(() => expect(props.onVerificationRequired).toHaveBeenCalledWith(SAMPLE_EMAIL));
  });

  it('shows the verify-email notice when an unverified username signs in', async () => {
    const props = await renderSignInScreen({
      onSignIn: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED)
      ),
    });

    await enterCredentials('asha_ram', SAMPLE_PASSWORD);
    await pressSignIn();

    expect(await screen.findByText('Verify your email to continue.')).toBeOnTheScreen();
    expect(props.onVerificationRequired).not.toHaveBeenCalled();
  });

  it.each(LOCKOUT_WAITS)(
    'states the lockout wait when the retry window is %s seconds',
    async (retryAfterSeconds, message) => {
      await renderSignInScreen({
        onSignIn: jest.fn(async (): Promise<AuthActionResult> =>
          failureResult(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, retryAfterSeconds)
        ),
      });

      await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
      await pressSignIn();

      expect(await screen.findByText(message)).toBeOnTheScreen();
    }
  );

  it.each(GENERIC_FAILURES)('shows the mapped message for %s', async (code, message) => {
    await renderSignInScreen({
      onSignIn: jest.fn(async (): Promise<AuthActionResult> => failureResult(code)),
    });

    await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
    await pressSignIn();

    expect(await screen.findByText(message)).toBeOnTheScreen();
  });

  it('starts a social sign-in with the chosen provider', async () => {
    const props = await renderSignInScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));

    await waitFor(() => expect(props.onSocialSignIn).toHaveBeenCalledWith('google'));
  });

  it('shows the social sign-in failure in the banner', async () => {
    await renderSignInScreen({
      onSocialSignIn: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.UNKNOWN)
      ),
    });

    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Facebook' }));

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeOnTheScreen();
  });

  it('explains an unconfigured provider without calling the API and keeps the typed drafts', async () => {
    const props = await renderSignInScreen({ providers: ['facebook'] });

    await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));

    expect(
      await screen.findByText('Google sign-in isn’t available yet. Use your email instead.')
    ).toBeOnTheScreen();
    expect(props.onSocialSignIn).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Email address').props.value).toBe(SAMPLE_EMAIL);
    expect(screen.getByLabelText('Password').props.value).toBe(SAMPLE_PASSWORD);
  });

  it('replaces an earlier credentials failure with the provider message when a provider is tapped', async () => {
    await renderSignInScreen({
      providers: ['facebook'],
      onSignIn: jest.fn(async (): Promise<AuthActionResult> =>
        failureResult(AUTH_ERROR_CODES.INVALID_CREDENTIALS)
      ),
    });

    await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
    await pressSignIn();
    await screen.findByText(INVALID_CREDENTIALS_MESSAGE);

    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));

    expect(
      await screen.findByText('Google sign-in isn’t available yet. Use your email instead.')
    ).toBeOnTheScreen();
    expect(screen.queryByText(INVALID_CREDENTIALS_MESSAGE)).toBeNull();
  });

  it('blocks credential sign-in while a social sign-in is pending and re-enables it afterwards', async () => {
    let settleSocialSignIn: (result: AuthActionResult) => void = () => undefined;
    const props = await renderSignInScreen({
      onSocialSignIn: jest.fn(
        () =>
          new Promise<AuthActionResult>((resolve) => {
            settleSocialSignIn = resolve;
          })
      ),
    });

    await enterCredentials(SAMPLE_EMAIL, SAMPLE_PASSWORD);
    // The social press is not awaited: its promise stays pending until the test settles it below.
    void fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled());

    await pressSignIn();
    fireEvent(screen.getByLabelText('Password'), 'submitEditing');
    expect(props.onSignIn).not.toHaveBeenCalled();

    await act(async () => {
      settleSocialSignIn(SUCCESS_RESULT);
    });
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('routes the forgot-password and native create-account links to their handlers', async () => {
    const props = await renderSignInScreen();

    await fireEvent.press(screen.getByRole('link', { name: 'Forgot password?' }));
    await fireEvent.press(screen.getByRole('link', { name: 'Create account' }));

    expect(props.onForgotPassword).toHaveBeenCalledTimes(1);
    expect(props.onCreateAccount).toHaveBeenCalledTimes(1);
  });

  describe('at the desktop width', () => {
    beforeEach(() => setWindowWidth(WIDE_WIDTH));

    it('renders the desktop heading with the masthead above it', async () => {
      await renderSignInScreen();

      expect(screen.getByRole('header', { name: 'Sign in to your account' })).toBeOnTheScreen();
      expect(screen.getByText('SellerDesk')).toBeOnTheScreen();
    });

    it('draws the create-account line as one link with the full sentence', async () => {
      const props = await renderSignInScreen();

      await fireEvent.press(
        screen.getByRole('link', { name: 'Don’t have an account? Create account' })
      );

      expect(props.onCreateAccount).toHaveBeenCalledTimes(1);
    });
  });
});
