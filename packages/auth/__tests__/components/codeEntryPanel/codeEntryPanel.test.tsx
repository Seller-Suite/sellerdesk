import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from '@repo/ui';

import { CodeEntryPanel } from '../../../src/components/codeEntryPanel';
import type { CodeEntryCopy } from '../../../src/components/codeEntryPanel';
import type { CodeVerification } from '../../../src/hooks/useCodeVerification';
import { SAMPLE_CODE } from '../../utils/authFixtures';

const copy: CodeEntryCopy = {
  backLabel: 'Back to sign up',
  heading: 'Check your email',
  description: <Text>We sent a 6-digit code to</Text>,
  submitLabel: 'Verify email',
};

/** Builds a verification state with mocked actions; the countdown defaults to running with 30 seconds left. */
function buildVerification(overrides: Partial<CodeVerification> = {}): CodeVerification {
  return {
    code: '',
    status: 'default',
    notice: undefined,
    lockout: undefined,
    countdown: { remainingSeconds: 30, isRunning: true, restart: jest.fn() },
    codeSendFailed: false,
    isVerifying: false,
    isResending: false,
    canSubmit: false,
    changeCode: jest.fn(),
    submitCode: jest.fn(async () => undefined),
    resendCode: jest.fn(async () => undefined),
    endLockout: jest.fn(),
    pasteCode: jest.fn(async () => undefined),
    ...overrides,
  };
}

describe('CodeEntryPanel', () => {
  it('shows the default copy, the expiry note and a disabled verify button until six digits are entered', async () => {
    await render(
      <CodeEntryPanel copy={copy} onBack={jest.fn()} verification={buildVerification()} />
    );

    expect(screen.getByRole('header', { name: 'Check your email' })).toBeOnTheScreen();
    expect(screen.getByText('Your code expires in 10 minutes.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Verify email' })).toBeDisabled();
    expect(screen.getByText('Resend code in 00:30')).toBeOnTheScreen();
    expect(screen.getByText('Can’t find it? Check your spam or junk folder.')).toBeOnTheScreen();
  });

  it('sets the spam reminder at body-compact and steps it down to caption from lg', async () => {
    await render(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        verification={buildVerification({ status: 'default' })}
      />
    );

    expect(screen.getByText('Can’t find it? Check your spam or junk folder.')).toHaveProp(
      'className',
      expect.stringContaining('lg:text-caption')
    );
  });

  it('submits a complete code through the verify button', async () => {
    const verification = buildVerification({ code: SAMPLE_CODE, canSubmit: true });
    await render(<CodeEntryPanel copy={copy} onBack={jest.fn()} verification={verification} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));
    expect(verification.submitCode).toHaveBeenCalledTimes(1);
  });

  it('shows the incorrect-code heading, error and danger digits', async () => {
    await render(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        verification={buildVerification({
          code: SAMPLE_CODE,
          canSubmit: true,
          status: 'incorrect',
        })}
      />
    );

    expect(screen.getByRole('header', { name: 'That code isn’t right' })).toBeOnTheScreen();
    expect(
      screen.getByText('Check the 6 digits and try again. Use the latest code we sent.')
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Digit 1 of 6')).toHaveProp(
      'className',
      expect.stringContaining('border-destructive')
    );
  });

  it('turns the action into a new-code request when the code has expired', async () => {
    const verification = buildVerification({
      status: 'expired',
      countdown: { remainingSeconds: 0, isRunning: false, restart: jest.fn() },
    });
    await render(<CodeEntryPanel copy={copy} onBack={jest.fn()} verification={verification} />);

    expect(screen.getByRole('header', { name: 'Your code has expired' })).toBeOnTheScreen();
    expect(screen.getByText('You can request a new code now.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Send a new code' }));
    expect(verification.resendCode).toHaveBeenCalledTimes(1);
  });

  it('does not re-submit an expired code when Return is pressed in a digit box', async () => {
    const verification = buildVerification({
      status: 'expired',
      code: SAMPLE_CODE,
      countdown: { remainingSeconds: 0, isRunning: false, restart: jest.fn() },
    });
    await render(<CodeEntryPanel copy={copy} onBack={jest.fn()} verification={verification} />);

    await fireEvent(screen.getByLabelText('Digit 6 of 6'), 'submitEditing');

    expect(verification.submitCode).not.toHaveBeenCalled();
  });

  it('submits the code when Return is pressed in a digit box before it has expired', async () => {
    const verification = buildVerification({ code: SAMPLE_CODE, canSubmit: true });
    await render(<CodeEntryPanel copy={copy} onBack={jest.fn()} verification={verification} />);

    await fireEvent(screen.getByLabelText('Digit 6 of 6'), 'submitEditing');

    expect(verification.submitCode).toHaveBeenCalledTimes(1);
  });

  it('keeps the new-code action disabled while the cooldown is running', async () => {
    await render(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        verification={buildVerification({ status: 'expired' })}
      />
    );

    expect(screen.getByRole('button', { name: 'Send a new code' })).toBeDisabled();
    expect(screen.getByText('Resend code in 00:30')).toBeOnTheScreen();
  });

  it('shows a notice banner when one is present', async () => {
    await render(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        verification={buildVerification({ notice: 'Unable to connect.' })}
      />
    );

    expect(screen.getByText('Unable to connect.')).toBeOnTheScreen();
  });

  it('offers a Resend link once the cooldown ends and the paste link only when a reader is given', async () => {
    const verification = buildVerification({
      canSubmit: false,
      countdown: { remainingSeconds: 0, isRunning: false, restart: jest.fn() },
    });
    const onPasteFromClipboard = jest.fn();
    await render(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        onPasteFromClipboard={onPasteFromClipboard}
        verification={verification}
      />
    );

    await fireEvent.press(screen.getByRole('link', { name: 'Resend code' }));
    expect(verification.resendCode).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('link', { name: 'Paste code from email' }));
    expect(onPasteFromClipboard).toHaveBeenCalledTimes(1);
  });

  it('omits the paste link when no clipboard reader is provided', async () => {
    await render(
      <CodeEntryPanel copy={copy} onBack={jest.fn()} verification={buildVerification()} />
    );

    expect(screen.queryByRole('link', { name: 'Paste code from email' })).toBeNull();
  });

  it('shows the paste link only in the default state, not for an incorrect or expired code', async () => {
    const onPasteFromClipboard = jest.fn();
    const { rerender } = await render(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        onPasteFromClipboard={onPasteFromClipboard}
        verification={buildVerification({ status: 'default' })}
      />
    );
    expect(screen.getByRole('link', { name: 'Paste code from email' })).toBeOnTheScreen();

    await rerender(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        onPasteFromClipboard={onPasteFromClipboard}
        verification={buildVerification({ status: 'incorrect' })}
      />
    );
    expect(screen.queryByRole('link', { name: 'Paste code from email' })).toBeNull();

    await rerender(
      <CodeEntryPanel
        copy={copy}
        onBack={jest.fn()}
        onPasteFromClipboard={onPasteFromClipboard}
        verification={buildVerification({ status: 'expired' })}
      />
    );
    expect(screen.queryByRole('link', { name: 'Paste code from email' })).toBeNull();
  });

  it('shows the expiry note', async () => {
    await render(
      <CodeEntryPanel copy={copy} onBack={jest.fn()} verification={buildVerification()} />
    );

    expect(screen.getByText('Your code expires in 10 minutes.')).toBeOnTheScreen();
  });

  it('routes the back link to its handler', async () => {
    const onBack = jest.fn();
    await render(<CodeEntryPanel copy={copy} onBack={onBack} verification={buildVerification()} />);

    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign up' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
