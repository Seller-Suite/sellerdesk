import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { AuthScreen } from '../../src/screens/authScreen';

async function setupScreen(signIn = jest.fn(async (): Promise<string | undefined> => undefined)) {
  const signUp = jest.fn(async () => undefined);
  await render(<AuthScreen signIn={signIn} signUp={signUp} />);
  return { signIn, signUp };
}

async function enterCredentials(password: string, label = 'Email or username') {
  await fireEvent.changeText(screen.getByLabelText(label), ' Asha@Example.COM ');
  await fireEvent.changeText(screen.getByLabelText('Password'), password);
}

describe('AuthScreen', () => {
  it('signs in with email and password', async () => {
    const { signIn } = await setupScreen();

    await enterCredentials('my test password');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() =>
      expect(signIn).toHaveBeenCalledWith({
        email: 'asha@example.com',
        password: 'my test password',
      })
    );
  });

  it('requires a display name and a password that meets the signup rules for signup', async () => {
    const { signUp } = await setupScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Create an account' }));
    await enterCredentials('short', 'Email');
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText(/Use at least 8 characters/)).toBeOnTheScreen();
    expect(screen.getByText('Enter a display name of 1 to 100 characters.')).toBeOnTheScreen();
    expect(signUp).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText('Display name'), ' Asha Rao ');
    await enterCredentials('Abcdef1!', 'Email');
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith({
        name: 'Asha Rao',
        email: 'asha@example.com',
        password: 'Abcdef1!',
      })
    );
    expect(await screen.findByText('Check your email')).toBeOnTheScreen();
  });

  it('shows a sign-in failure and keeps the email available for retry', async () => {
    await setupScreen(jest.fn(async () => 'Invalid email or password'));

    await enterCredentials('my test password');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    expect(screen.getByLabelText('Email or username').props.value).toBe(' Asha@Example.COM ');
  });
});
