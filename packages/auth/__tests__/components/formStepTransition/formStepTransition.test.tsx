import { act, render, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Text } from 'react-native';

import { FormStepTransition } from '../../../src/components/formStepTransition/formStepTransition';

const STEPS = ['email', 'code'] as const;

/** Renders the transition with a label per step so tests can see which one is showing. */
function renderTransition(step: (typeof STEPS)[number]) {
  return (
    <FormStepTransition order={STEPS} step={step}>
      {(shown) => <Text>{`Showing ${shown}`}</Text>}
    </FormStepTransition>
  );
}

describe('FormStepTransition', () => {
  afterEach(() => jest.restoreAllMocks());

  it('shows the requested step on first render', async () => {
    await render(renderTransition('email'));
    expect(screen.getByText('Showing email')).toBeOnTheScreen();
  });

  it('swaps to the new step after the outgoing step animates away', async () => {
    const view = await render(renderTransition('email'));

    await view.rerender(renderTransition('code'));

    expect(await screen.findByText('Showing code')).toBeOnTheScreen();
    expect(screen.queryByText('Showing email')).toBeNull();
  });

  it('can swap back to the earlier step', async () => {
    const view = await render(renderTransition('email'));
    await view.rerender(renderTransition('code'));
    await screen.findByText('Showing code');

    await view.rerender(renderTransition('email'));

    expect(await screen.findByText('Showing email')).toBeOnTheScreen();
  });

  it('keeps the visible step when the request flips back before the exit finishes', async () => {
    const view = await render(renderTransition('email'));

    await view.rerender(renderTransition('code'));
    await view.rerender(renderTransition('email'));

    await waitFor(() => expect(screen.getByText('Showing email')).toBeOnTheScreen());
    expect(screen.queryByText('Showing code')).toBeNull();
  });

  it('swaps at once when the device asks for reduced motion', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    const view = await render(renderTransition('email'));
    await act(async () => {});

    await view.rerender(renderTransition('code'));

    expect(screen.getByText('Showing code')).toBeOnTheScreen();
  });
});
