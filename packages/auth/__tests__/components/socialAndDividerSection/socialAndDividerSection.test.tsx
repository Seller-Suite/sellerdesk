import { render, screen } from '@testing-library/react-native';

import { SocialAndDividerSection } from '../../../src/components/socialAndDividerSection';

describe('SocialAndDividerSection', () => {
  it('always renders both provider buttons and the divider', async () => {
    await render(<SocialAndDividerSection onSelectProvider={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Continue with Facebook' })).toBeOnTheScreen();
    expect(screen.getByText('or continue with email')).toBeOnTheScreen();
  });

  it('disables the provider buttons while a request is pending', async () => {
    await render(
      <SocialAndDividerSection onSelectProvider={jest.fn()} pendingProvider="facebook" />
    );

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue with Facebook' })).toBeBusy();
  });
});
