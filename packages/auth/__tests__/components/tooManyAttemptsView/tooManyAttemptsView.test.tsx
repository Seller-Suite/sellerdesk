import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { TooManyAttemptsView } from '../../../src/components/tooManyAttemptsView';

describe('TooManyAttemptsView', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('states the wait in whole minutes rounded up from the server window', async () => {
    await render(
      <TooManyAttemptsView onBackToSignIn={jest.fn()} onRetry={jest.fn()} retryAfterSeconds={900} />
    );

    expect(
      screen.getByText('Try again in 15 minutes. Requesting another code won’t reset this limit.')
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again in 15:00' })).toBeDisabled();
  });

  it('uses the singular unit for a one-minute wait', async () => {
    await render(
      <TooManyAttemptsView onBackToSignIn={jest.fn()} onRetry={jest.fn()} retryAfterSeconds={60} />
    );

    expect(
      screen.getByText('Try again in 1 minute. Requesting another code won’t reset this limit.')
    ).toBeOnTheScreen();
  });

  it('counts the retry button down and enables it when the lock ends', async () => {
    const onRetry = jest.fn();
    await render(
      <TooManyAttemptsView onBackToSignIn={jest.fn()} onRetry={onRetry} retryAfterSeconds={2} />
    );

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen.getByRole('button', { name: 'Try again in 00:01' })).toBeDisabled();

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toBeEnabled();
    await fireEvent.press(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('uses a custom label for the top back link when one is given', async () => {
    const onBackToSignUp = jest.fn();
    await render(
      <TooManyAttemptsView
        onBackToSignIn={jest.fn()}
        onBackToSignUp={onBackToSignUp}
        onRetry={jest.fn()}
        retryAfterSeconds={900}
        topLinkLabel="Back to forgot password"
      />
    );

    await fireEvent.press(screen.getByRole('link', { name: 'Back to forgot password' }));
    expect(onBackToSignUp).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('link', { name: 'Back to sign up' })).toBeNull();
  });

  it('offers a back-to-sign-up link at the top and a back-to-sign-in link under the help line, and shows support as plain text', async () => {
    const onBackToSignIn = jest.fn();
    const onBackToSignUp = jest.fn();
    await render(
      <TooManyAttemptsView
        onBackToSignIn={onBackToSignIn}
        onBackToSignUp={onBackToSignUp}
        onRetry={jest.fn()}
        retryAfterSeconds={900}
      />
    );

    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign up' }));
    expect(onBackToSignUp).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign in' }));
    expect(onBackToSignIn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Need help? Contact support.')).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Contact support.' })).toBeNull();
  });
});
