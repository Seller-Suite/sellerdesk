import { fireEvent, render, screen } from '@testing-library/react-native';

import { FacebookLogo, GoogleLogo, SocialSignInRow } from '../../../src/components/socialSignInRow';

describe('SocialSignInRow', () => {
  it('always renders a button for Google and Facebook', async () => {
    await render(<SocialSignInRow onSelectProvider={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Continue with Facebook' })).toBeOnTheScreen();
  });

  it('reports the chosen provider when its button is pressed', async () => {
    const onSelectProvider = jest.fn();
    await render(<SocialSignInRow onSelectProvider={onSelectProvider} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Facebook' }));
    expect(onSelectProvider).toHaveBeenCalledWith('facebook');
  });

  it('keeps an unconfigured provider pressable so the screen can explain it', async () => {
    const onSelectProvider = jest.fn();
    await render(<SocialSignInRow onSelectProvider={onSelectProvider} />);

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(onSelectProvider).toHaveBeenCalledWith('google');
  });

  it('disables every provider while one request is pending and marks that one busy', async () => {
    await render(<SocialSignInRow onSelectProvider={jest.fn()} pendingProvider="google" />);

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue with Facebook' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeBusy();
  });

  it('disables the buttons when the caller disables the row', async () => {
    await render(<SocialSignInRow disabled onSelectProvider={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Continue with Facebook' })).toBeDisabled();
  });

  it('renders both provider logos at the default and a custom size', async () => {
    const defaultLogo = await render(<GoogleLogo />);
    expect(JSON.stringify(defaultLogo.toJSON())).toContain('"width":24');

    const customLogo = await render(<FacebookLogo size={32} />);
    expect(JSON.stringify(customLogo.toJSON())).toContain('"width":32');
  });

  it('uses the 48px compact provider buttons when the row is compact', async () => {
    await render(<SocialSignInRow compact onSelectProvider={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toHaveProp(
      'className',
      expect.stringContaining('h-12')
    );
  });
});
