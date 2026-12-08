import { fireEvent, render, screen } from '@testing-library/react-native';

import { EmptyState } from '../../src/emptyState';

describe('EmptyState', () => {
  it('announces the title as a header with its description', async () => {
    await render(
      <EmptyState
        description="Messages from customers will appear here."
        title="No conversations yet"
      />
    );

    expect(screen.getByRole('header', { name: 'No conversations yet' })).toBeOnTheScreen();
    expect(screen.getByText('Messages from customers will appear here.')).toBeOnTheScreen();
  });

  it('omits the description when none is given', async () => {
    await render(<EmptyState title="Nothing here" />);

    expect(screen.getByText('Nothing here')).toBeOnTheScreen();
    expect(screen.queryByText('Messages from customers will appear here.')).toBeNull();
  });

  it('shows the icon as decorative, so it is not announced', async () => {
    await render(<EmptyState icon="messageCircle" title="No conversations yet" />);

    expect(screen.queryByRole('image')).toBeNull();
    expect(screen.getByRole('header', { name: 'No conversations yet' })).toBeOnTheScreen();
  });

  it('renders no action button when no action is given', async () => {
    await render(<EmptyState title="Nothing here" />);

    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders the action as a button that calls its onPress', async () => {
    const onPress = jest.fn();

    await render(
      <EmptyState action={{ label: 'Connect Instagram', onPress }} title="No channels connected" />
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Connect Instagram' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('uses the action accessibilityLabel for the button name when one is given', async () => {
    await render(
      <EmptyState
        action={{
          accessibilityLabel: 'Connect your Instagram account',
          label: 'Connect',
          onPress: jest.fn(),
        }}
        title="No channels connected"
      />
    );

    expect(
      screen.getByRole('button', { name: 'Connect your Instagram account' })
    ).toBeOnTheScreen();
  });
});
