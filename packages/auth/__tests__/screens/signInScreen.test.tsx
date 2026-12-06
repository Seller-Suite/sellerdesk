import { AUTH_ERROR_CODES } from '@repo/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { SignInScreen } from '../../src/screens/signInScreen';
import type { AuthActionResult, SignInScreenProps } from '../../src/types';
import { failureResult, SAMPLE_CODE, SAMPLE_EMAIL, SUCCESS_RESULT } from '../utils/authFixtures';

/** Renders the sign-in flow with successful actions unless a test overrides an outcome. */
async function renderSignInScreen(overrides: Partial<SignInScreenProps> = {}) {
  const props = {
    providers: ['google', 'facebook'],
    onSendCode: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onSubmitCode: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onSocialSignIn: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onSignedIn: jest.fn(),
    ...overrides,
  } satisfies SignInScreenProps;
  await render(<SignInScreen {...props} />);
  return props;
}

/** Enters an address and submits the code request. */
async function sendCode(email: string) {
  await fireEvent.changeText(screen.getByLabelText('Email address'), email);
  await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));
}

describe('SignInScreen', () => {
  it('sends a code to the normalized address and completes sign-in after confirmation', async () => {
    const props = await renderSignInScreen();
    expect(screen.queryByLabelText('Password')).toBeNull();

    await sendCode(` ${SAMPLE_EMAIL.toUpperCase()} `);
    expect(await screen.findByText(`${SAMPLE_EMAIL}.`)).toBeOnTheScreen();
    expect(props.onSendCode).toHaveBeenCalledWith(SAMPLE_EMAIL);
    expect(props.onSignedIn).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify and sign in' }));
    await waitFor(() => expect(props.onSignedIn).toHaveBeenCalledTimes(1));
    expect(props.onSubmitCode).toHaveBeenCalledWith({ email: SAMPLE_EMAIL, code: SAMPLE_CODE });
  });

  it('lets the user return to the email field without losing the address', async () => {
    await renderSignInScreen();
    await sendCode(SAMPLE_EMAIL);

    await fireEvent.press(await screen.findByRole('link', { name: 'Change email' }));
    const emailField = await screen.findByLabelText('Email address');
    expect(emailField).toHaveProp('value', SAMPLE_EMAIL);
    expect(emailField).toHaveProp('autoFocus', true);
    expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();
  });

  it('does not steal focus on first load', async () => {
    await renderSignInScreen();
    expect(screen.getByLabelText('Email address')).toHaveProp('autoFocus', false);
  });

  it('keeps the wordmark and inbox illustration on screen while the form changes', async () => {
    await renderSignInScreen();
    expect(screen.getAllByText('SellerDesk')).toHaveLength(1);
    expect(screen.getByText('Unified Inbox', { includeHiddenElements: true })).toBeOnTheScreen();

    await sendCode(SAMPLE_EMAIL);
    await screen.findByLabelText('Digit 1 of 6');

    expect(screen.getAllByText('SellerDesk')).toHaveLength(1);
    expect(screen.getByText('Unified Inbox', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it('does not complete sign-in when the code step reports a failure', async () => {
    const props = await renderSignInScreen({
      onSubmitCode: jest.fn(async () => failureResult(AUTH_ERROR_CODES.NETWORK_ERROR)),
    });
    await sendCode(SAMPLE_EMAIL);

    await fireEvent.changeText(await screen.findByLabelText('Digit 1 of 6'), SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify and sign in' }));

    await waitFor(() => expect(props.onSubmitCode).toHaveBeenCalledTimes(1));
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it('keeps the user on email entry if the send request fails', async () => {
    await renderSignInScreen({
      onSendCode: async () => failureResult(AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE),
    });
    await sendCode(SAMPLE_EMAIL);

    expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();
  });

  it('continues to offer social sign-in', async () => {
    const props = await renderSignInScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(props.onSocialSignIn).toHaveBeenCalledWith('google');
  });
});
