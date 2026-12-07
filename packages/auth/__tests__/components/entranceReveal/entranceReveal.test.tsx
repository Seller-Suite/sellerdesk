import { act, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Text } from 'react-native';

import { EntranceReveal } from '../../../src/components/entranceReveal/entranceReveal';

describe('EntranceReveal', () => {
  afterEach(() => jest.restoreAllMocks());

  it('renders its children', async () => {
    await render(
      <EntranceReveal delayMs={50}>
        <Text>Revealed content</Text>
      </EntranceReveal>
    );

    expect(screen.getByText('Revealed content')).toBeOnTheScreen();
  });

  it('shows the final state straight away when reduced motion is on', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);

    await render(
      <EntranceReveal testID="reveal">
        <Text>Revealed content</Text>
      </EntranceReveal>
    );
    await act(async () => {});

    expect(screen.getByTestId('reveal')).toHaveStyle({ opacity: 1 });
  });
});
