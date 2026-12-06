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
    const onBackToSignIn = jest.fn();
    await render(
      <TooManyAttemptsView
        onBackToSignIn={onBackToSignIn}
        onRetry={jest.fn()}
        retryAfterSeconds={900}
        topLinkLabel="Change email"
      />
    );

    await fireEvent.press(screen.getByRole('link', { name: 'Change email' }));
    expect(onBackToSignIn).toHaveBeenCalledTimes(1);
  });

  it('offers a back-to-sign-in link at the top and under the help line, and shows support as plain text', async () => {
    const onBackToSignIn = jest.fn();
    await render(
      <TooManyAttemptsView
        onBackToSignIn={onBackToSignIn}
        onRetry={jest.fn()}
        retryAfterSeconds={900}
      />
    );

    const backLinks = screen.getAllByRole('link', { name: 'Back to sign in' });
    expect(backLinks).toHaveLength(2);
    for (const backLink of backLinks) await fireEvent.press(backLink);
    expect(onBackToSignIn).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Need help? Contact support.')).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Contact support.' })).toBeNull();
  });
});
