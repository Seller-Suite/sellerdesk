import { fireEvent, render, screen } from '@testing-library/react-native';

import { PasswordUpdatedScreen } from '../../src/screens/passwordUpdatedScreen';

describe('PasswordUpdatedScreen', () => {
  it('confirms the password change and returns to sign in', async () => {
    const onBackToSignIn = jest.fn();
    await render(<PasswordUpdatedScreen onBackToSignIn={onBackToSignIn} />);

    expect(screen.getByText('Password updated')).toBeOnTheScreen();
    expect(
      screen.getByText('For your security, other sessions have been signed out.')
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(onBackToSignIn).toHaveBeenCalledTimes(1);
  });
});
