import { fireEvent, render, screen } from '@testing-library/react-native';

import { RecoveryScreen } from '../../src/screens/recoveryScreen';

it('shows an expired reset link and permits returning to sign-in', async () => {
  const onBack = jest.fn();
  await render(<RecoveryScreen mode="reset" invalidLink submit={jest.fn()} onBack={onBack} />);
  expect(screen.getByRole('alert')).toHaveTextContent(/invalid or expired/);
  await fireEvent.press(screen.getByRole('button', { name: 'Back to sign in' }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

it('validates inputs, reports delivery errors, and allows a retry', async () => {
  const submit = jest
    .fn<Promise<string | undefined>, [string]>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce('Try again shortly.')
    .mockResolvedValueOnce(undefined);
  await render(<RecoveryScreen mode="forgot" submit={submit} onBack={jest.fn()} />);
  const button = screen.getByRole('button', { name: 'Send reset link' });

  await fireEvent.press(button);
  expect(submit).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Email'), ' Asha@Example.com ');
  await fireEvent.press(button);
  expect(await screen.findByText(/Could not reach SellerDesk/)).toBeOnTheScreen();
  await fireEvent.press(button);
  expect(await screen.findByText('Try again shortly.')).toBeOnTheScreen();
  await fireEvent.press(button);
  expect(await screen.findByText(/check your inbox/)).toBeOnTheScreen();
  expect(submit).toHaveBeenLastCalledWith('asha@example.com');
});
