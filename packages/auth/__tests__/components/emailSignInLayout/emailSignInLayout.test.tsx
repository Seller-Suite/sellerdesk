import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import {
  EmailAuthAction,
  EmailSignInLayout,
} from '../../../src/components/emailSignInLayout/emailSignInLayout';

describe('EmailSignInLayout', () => {
  it('shows the wordmark above the form content', async () => {
    await render(
      <EmailSignInLayout>
        <Text>Form content</Text>
      </EmailSignInLayout>
    );

    expect(screen.getByText('SellerDesk')).toBeOnTheScreen();
    expect(screen.getByText('Form content')).toBeOnTheScreen();
  });

  it('offers a back button only when a back handler is given', async () => {
    const onBack = jest.fn();
    const view = await render(<EmailSignInLayout>{null}</EmailSignInLayout>);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();

    await view.rerender(<EmailSignInLayout onBack={onBack}>{null}</EmailSignInLayout>);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('EmailAuthAction', () => {
  it('calls its handler when pressed', async () => {
    const onPress = jest.fn();
    await render(<EmailAuthAction label="Send sign-in code" onPress={onPress} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('does not call its handler while disabled', async () => {
    const onPress = jest.fn();
    await render(<EmailAuthAction disabled label="Send sign-in code" onPress={onPress} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));

    expect(onPress).not.toHaveBeenCalled();
  });

  it('marks itself busy while submitting', async () => {
    await render(<EmailAuthAction busy label="Send sign-in code" onPress={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Send sign-in code' })).toHaveProp(
      'accessibilityState',
      expect.objectContaining({ busy: true })
    );
  });
});
