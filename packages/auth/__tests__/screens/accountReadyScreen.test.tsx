import { fireEvent, render, screen } from '@testing-library/react-native';

import { AccountReadyScreen } from '../../src/screens/accountReadyScreen';

describe('AccountReadyScreen', () => {
  it('confirms the account is ready and continues to the inbox', async () => {
    const onContinue = jest.fn();
    await render(<AccountReadyScreen onContinue={onContinue} />);

    expect(screen.getByText('You’re all set')).toBeOnTheScreen();
    expect(
      screen.getByText('Your email is verified and your SellerDesk account is ready.')
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Continue to inbox' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});
