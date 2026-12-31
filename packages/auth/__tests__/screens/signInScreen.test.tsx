import type { ComponentProps } from 'react';
import { AUTH_ERROR_CODES, RESEND_COOLDOWN_SECONDS } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { SignInScreen } from '../../src/screens/signInScreen';
import type { AuthActionResult, SignInScreenProps } from '../../src/types';
import { failureResult, SAMPLE_CODE, SAMPLE_EMAIL, SUCCESS_RESULT } from '../utils/authFixtures';

// Record the actual public UI callbacks before the native renderer strips them, while forwarding to real controls.
const mockPressHandlers = new Map<string, () => void | Promise<void>>();
const mockEditHandlers = new Map<string, (text: string) => void>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Pressable: (props: ComponentProps<typeof actual.Pressable>) => {
      if (props.accessibilityLabel && typeof props.onPress === 'function')
        mockPressHandlers.set(
          props.accessibilityLabel,
          props.onPress as () => void | Promise<void>
        );
      return <actual.Pressable {...props} />;
    },
    TextInput: (props: ComponentProps<typeof actual.TextInput>) => {
      if (props.accessibilityLabel && props.onChangeText)
        mockEditHandlers.set(props.accessibilityLabel, props.onChangeText);
      return <actual.TextInput {...props} />;
    },
    TextLink: (props: ComponentProps<typeof actual.TextLink>) => {
      if (typeof props.children === 'string' && typeof props.onPress === 'function')
        mockPressHandlers.set(props.children, props.onPress as () => void | Promise<void>);
      return <actual.TextLink {...props} />;
    },
  };
});

function pressHandler(name: string) {
  const handler = mockPressHandlers.get(name);
  if (!handler) throw new Error(`Missing actual control callback: ${name}`);
  return handler;
}

function editHandler(name: string) {
  const handler = mockEditHandlers.get(name);
  if (!handler) throw new Error(`Missing actual text control callback: ${name}`);
  return handler;
}

function heldResult() {
  let resolve!: (result: AuthActionResult) => void;
  const promise = new Promise<AuthActionResult>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockPressHandlers.clear();
  mockEditHandlers.clear();
});

/** Renders the sign-in flow with successful actions unless a test overrides an outcome. */
async function mountSignInScreen(overrides: Partial<SignInScreenProps> = {}) {
  const props = {
    providers: ['google', 'facebook'],
    onSendCode: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onSubmitCode: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onSocialSignIn: jest.fn(async (): Promise<AuthActionResult> => SUCCESS_RESULT),
    onSignedIn: jest.fn(),
    ...overrides,
  } satisfies SignInScreenProps;
  const view = await render(<SignInScreen {...props} />);
  return { props, view };
}

async function renderSignInScreen(overrides: Partial<SignInScreenProps> = {}) {
  return (await mountSignInScreen(overrides)).props;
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

  it('keeps the inbox illustration on screen while the form changes', async () => {
    await renderSignInScreen();
    expect(screen.getByText('Unified Inbox', { includeHiddenElements: true })).toBeOnTheScreen();

    await sendCode(SAMPLE_EMAIL);
    await screen.findByLabelText('Digit 1 of 6');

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

  it('rejects a malformed email entered by keyboard and never sends a code', async () => {
    const props = await renderSignInScreen();
    const input = screen.getByLabelText('Email address');
    await fireEvent.changeText(input, 'not an email');
    await fireEvent(screen.getByLabelText('Email address'), 'submitEditing');
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    expect(props.onSendCode).not.toHaveBeenCalled();
  });

  it('settles a thrown code-delivery error, shows safe retry copy, and does not open a challenge', async () => {
    const onSendCode = jest
      .fn()
      .mockRejectedValueOnce(new Error('TEST-ONLY lost delivery'))
      .mockResolvedValueOnce(SUCCESS_RESULT);
    const props = await renderSignInScreen({ onSendCode });
    await sendCode(SAMPLE_EMAIL);
    expect(
      await screen.findByText('Unable to connect. Check your internet connection and try again.')
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();
    expect(props.onSendCode).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));
    expect(await screen.findByText(`${SAMPLE_EMAIL}.`)).toBeOnTheScreen();
    expect(props.onSendCode).toHaveBeenCalledTimes(2);
  });

  it('retires a retained send and old edit after email A-B-A, but the current keyboard submit works', async () => {
    const props = await renderSignInScreen();
    await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
    const oldSend = pressHandler('Send sign-in code');
    const oldEdit = editHandler('Email address');
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'other@example.test');
    await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
    await act(async () => {
      oldEdit('retired@example.test');
      await oldSend();
    });
    expect(screen.getByLabelText('Email address')).toHaveProp('value', SAMPLE_EMAIL);
    expect(props.onSendCode).not.toHaveBeenCalled();
    await fireEvent(screen.getByLabelText('Email address'), 'submitEditing');
    expect(await screen.findByText(`${SAMPLE_EMAIL}.`)).toBeOnTheScreen();
    expect(props.onSendCode).toHaveBeenCalledWith(SAMPLE_EMAIL);
  });

  it('blocks duplicate and social actions and retained edits while code delivery is pending', async () => {
    const held = heldResult();
    const onSendCode = jest.fn(() => held.promise);
    const props = await renderSignInScreen({ onSendCode });
    await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
    const send = pressHandler('Send sign-in code');
    const social = pressHandler('Continue with Google');
    const edit = editHandler('Email address');
    let work: void | Promise<void> = undefined;
    await act(async () => {
      work = send();
      void send();
      void social();
      edit('retired@example.test');
    });
    await waitFor(() => expect(onSendCode).toHaveBeenCalledTimes(1));
    expect(props.onSocialSignIn).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Email address')).toHaveProp('value', SAMPLE_EMAIL);
    expect(screen.getByRole('button', { name: 'Send sign-in code' })).toBeDisabled();
    await act(async () => {
      held.resolve(SUCCESS_RESULT);
      await work;
    });
    expect(await screen.findByText(`${SAMPLE_EMAIL}.`)).toBeOnTheScreen();
  });

  it('does not retarget a retained email or social press to replacement actions in the same opening', async () => {
    const { props, view } = await mountSignInScreen();
    await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
    const oldSend = pressHandler('Send sign-in code');
    const newSend = jest.fn(async () => SUCCESS_RESULT);
    const newSocial = jest.fn(async () => SUCCESS_RESULT);
    await view.rerender(
      <SignInScreen {...props} onSendCode={newSend} onSocialSignIn={newSocial} />
    );
    await act(async () => oldSend());
    expect(props.onSendCode).not.toHaveBeenCalled();
    expect(newSend).not.toHaveBeenCalled();
    const retainedSocial = pressHandler('Continue with Google');
    const replacementSocial = jest.fn(async () => SUCCESS_RESULT);
    await view.rerender(
      <SignInScreen {...props} onSendCode={newSend} onSocialSignIn={replacementSocial} />
    );
    await act(async () => retainedSocial());
    expect(newSocial).not.toHaveBeenCalled();
    expect(replacementSocial).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(replacementSocial).toHaveBeenCalledWith('google');
  });

  it('retains the initial Back only while its email opening is current and retires in-flight code delivery', async () => {
    const held = heldResult();
    const onBack = jest.fn();
    const props = await renderSignInScreen({ onBack, onSendCode: jest.fn(() => held.promise) });
    await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
    const rejectedBack = pressHandler('Back');
    const send = pressHandler('Send sign-in code');
    let work: void | Promise<void> = undefined;
    await act(async () => {
      work = send();
    });
    await waitFor(() => expect(props.onSendCode).toHaveBeenCalledTimes(1));
    // The previous render's Back is retired; the current Back remains available to leave the route.
    await act(async () => rejectedBack());
    expect(onBack).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    await act(async () => {
      held.resolve(SUCCESS_RESULT);
      await work;
      await send();
    });
    expect(props.onSendCode).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();
  });

  it('blocks change email while verify is pending and discards a late accepted answer after unmount', async () => {
    const held = heldResult();
    const { props, view } = await mountSignInScreen({ onSubmitCode: jest.fn(() => held.promise) });
    await sendCode(SAMPLE_EMAIL);
    await fireEvent.changeText(await screen.findByLabelText('Digit 1 of 6'), SAMPLE_CODE);
    const change = pressHandler('Change email');
    const verify = pressHandler('Verify and sign in');
    let work: void | Promise<void> = undefined;
    await act(async () => {
      work = verify();
      void change();
    });
    await waitFor(() => expect(props.onSubmitCode).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText('Email address')).toBeNull();
    await view.unmount();
    await act(async () => {
      held.resolve(SUCCESS_RESULT);
      await work;
    });
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it('treats an actual thrown verification as uncertain, keeps the same challenge and never signs in', async () => {
    const props = await renderSignInScreen({
      onSubmitCode: jest.fn().mockRejectedValue(new Error('TEST-ONLY lost verify')),
    });
    await sendCode(SAMPLE_EMAIL);
    await fireEvent.changeText(await screen.findByLabelText('Digit 1 of 6'), SAMPLE_CODE);
    await fireEvent.press(screen.getByRole('button', { name: 'Verify and sign in' }));
    expect(
      await screen.findByText('Unable to connect. Check your internet connection and try again.')
    ).toBeOnTheScreen();
    expect(props.onSubmitCode).toHaveBeenCalledTimes(1);
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it('resends only for the original current address after the cooldown, then retires old email and code controls', async () => {
    jest.useFakeTimers();
    try {
      const props = await renderSignInScreen();
      await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
      const oldSend = pressHandler('Send sign-in code');
      await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));
      await screen.findByText(`${SAMPLE_EMAIL}.`);
      await act(async () => oldSend());
      expect(props.onSendCode).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(RESEND_COOLDOWN_SECONDS * 1000);
      });
      await fireEvent.press(screen.getByText('Resend code'));
      expect(props.onSendCode).toHaveBeenCalledTimes(2);
      expect(props.onSendCode).toHaveBeenLastCalledWith(SAMPLE_EMAIL);
      expect(screen.getByText('Resend code (00:30)')).toBeOnTheScreen();
      const oldChange = pressHandler('Change email');
      await fireEvent.press(screen.getByText('Change email'));
      await screen.findByLabelText('Email address');
      await act(async () => oldChange());
      expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });

  it('explains an unavailable social provider without dispatch and lets the configured provider act', async () => {
    const props = await renderSignInScreen({ providers: ['facebook'] });
    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(
      await screen.findByText('Google sign-in isn’t available yet. Use your email instead.')
    ).toBeOnTheScreen();
    expect(props.onSocialSignIn).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Facebook' }));
    expect(props.onSocialSignIn).toHaveBeenCalledWith('facebook');
  });

  it('holds the single shared slot during a social request and allows a fresh email after its definitive failure', async () => {
    const held = heldResult();
    const props = await renderSignInScreen({ onSocialSignIn: jest.fn(() => held.promise) });
    await fireEvent.changeText(screen.getByLabelText('Email address'), SAMPLE_EMAIL);
    const social = pressHandler('Continue with Google');
    const email = pressHandler('Send sign-in code');
    let work: void | Promise<void> = undefined;
    await act(async () => {
      work = social();
      void email();
    });
    expect(props.onSocialSignIn).toHaveBeenCalledTimes(1);
    expect(props.onSendCode).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send sign-in code' })).toBeDisabled();
    await act(async () => {
      held.resolve(failureResult(AUTH_ERROR_CODES.UNKNOWN));
      await work;
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));
    expect(await screen.findByText(`${SAMPLE_EMAIL}.`)).toBeOnTheScreen();
    expect(props.onSendCode).toHaveBeenCalledTimes(1);
  });

  it('an initial Back kept from an outgoing email panel cannot leave the new code challenge', async () => {
    const onBack = jest.fn();
    await renderSignInScreen({ onBack });
    const oldBack = pressHandler('Back');
    await sendCode(SAMPLE_EMAIL);
    await screen.findByLabelText('Digit 1 of 6');
    await act(async () => oldBack());
    expect(onBack).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Digit 1 of 6')).toBeOnTheScreen();
  });
});
