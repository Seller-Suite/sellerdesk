import { fireEvent, render, screen } from '@testing-library/react-native';

import { BackLink } from '../../../src/components/backLink';
import { BACK_LINK_ARROW_SIZE } from '../../../src/components/backLink/constants';

describe('BackLink', () => {
  it('is a named link that calls its handler when pressed', async () => {
    const onPress = jest.fn();
    await render(<BackLink label="Back to sign in" onPress={onPress} />);

    await fireEvent.press(screen.getByRole('link', { name: 'Back to sign in' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('uses a 16px arrow and a primary label', async () => {
    await render(<BackLink label="Back to sign in" onPress={jest.fn()} />);

    const label = screen.getByText('Back to sign in');
    expect(label).toHaveProp('className', expect.stringContaining('text-primary'));
    expect(BACK_LINK_ARROW_SIZE).toBe(16);
  });

  it('passes an optional hitSlop to the pressable and leaves it unset by default', async () => {
    const hitSlop = { top: 12, bottom: 13, left: 8, right: 8 };
    const { unmount } = await render(
      <BackLink hitSlop={hitSlop} label="Back to sign in" onPress={jest.fn()} />
    );
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveProp('hitSlop', hitSlop);
    await unmount();

    await render(<BackLink label="Back to sign in" onPress={jest.fn()} />);
    expect(screen.getByRole('link', { name: 'Back to sign in' }).props.hitSlop).toBeUndefined();
  });
});
