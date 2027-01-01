import { ThemeModeProvider } from '@repo/ui';
import { fireEvent, render, screen } from '@testing-library/react-native';

import type { SignOutPhase } from '@/auth/signOutLifecycle';
import { ONBOARDING_HEADER_COPY } from '@/workspaces/constants';
import { OnboardingHeaderActions } from '@/workspaces/onboardingHeaderActions';
import type { OnboardingAccount } from '@/workspaces/types';

const ACCOUNT: OnboardingAccount = { name: 'Asha Rao', email: 'asha@example.test' };
const themeStorage = { read: async () => null, write: async () => undefined };

type HeaderOptions = {
  account?: OnboardingAccount;
  onSignOut?: () => Promise<boolean>;
  phase?: SignOutPhase;
};

/** Builds the header as the route would, so a test can re-render it with a new phase or account. */
function buildHeader({ account, onSignOut = async () => true, phase }: HeaderOptions) {
  return (
    <ThemeModeProvider storage={themeStorage}>
      <OnboardingHeaderActions account={account} onSignOut={onSignOut} signOutPhase={phase} />
    </ThemeModeProvider>
  );
}

/** Renders the header and opens the account dialog. */
async function openAccountDialog(options: HeaderOptions) {
  const view = await render(buildHeader(options));
  await fireEvent.press(screen.getByRole('button', { name: 'Account' }));
  return {
    ...view,
    update: (next: HeaderOptions) => view.rerender(buildHeader(next)),
  };
}

describe('OnboardingHeaderActions account dialog', () => {
  it.each([
    ['name and email', ACCOUNT, 'Signed in as Asha Rao (asha@example.test)'],
    ['email alone', { email: 'asha@example.test' }, 'Signed in as asha@example.test'],
    ['name alone', { name: 'Asha Rao' }, 'Signed in as Asha Rao'],
  ])('names the signed-in account by %s', async (_label, account, expected) => {
    await openAccountDialog({ account });

    expect(screen.getByText(expected)).toBeOnTheScreen();
  });

  it('names nobody when the confirmed account carries neither name nor email', async () => {
    await openAccountDialog({ account: {} });

    expect(screen.queryByText(/Signed in as/)).not.toBeOnTheScreen();
    expect(screen.queryByText(ONBOARDING_HEADER_COPY.accountUnconfirmed)).not.toBeOnTheScreen();
  });

  it('holds sign-out back and says why while the account is not confirmed', async () => {
    const onSignOut = jest.fn(async () => true);
    await openAccountDialog({ onSignOut });

    expect(screen.getByText(ONBOARDING_HEADER_COPY.accountUnconfirmed)).toBeOnTheScreen();
    expect(screen.queryByText(/Signed in as/)).not.toBeOnTheScreen();
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    expect(signOut).toBeDisabled();
    await fireEvent.press(signOut);
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it('shows the failure message when a refused sign-out leaves the shared phase idle', async () => {
    const onSignOut = jest.fn(async () => false);
    await openAccountDialog({ account: ACCOUNT, onSignOut, phase: 'idle' });

    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));

    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(ONBOARDING_HEADER_COPY.signOutFailed)).toBeOnTheScreen();
  });

  it('shows the failure message when sign-out throws', async () => {
    const onSignOut = jest.fn(async () => {
      throw new Error('transport');
    });
    await openAccountDialog({ account: ACCOUNT, onSignOut, phase: 'idle' });

    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText(ONBOARDING_HEADER_COPY.signOutFailed)).toBeOnTheScreen();
  });

  it('offers only a status check after an unknown outcome, then explains a check that finds the seller still signed in', async () => {
    const onSignOut = jest.fn(async () => false);
    const view = await openAccountDialog({ account: ACCOUNT, onSignOut, phase: 'unknown' });

    expect(screen.getByText(ONBOARDING_HEADER_COPY.signOutUnknown)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Check sign-out status' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    // While the outcome is still unknown the unknown message stands alone.
    expect(screen.queryByText(ONBOARDING_HEADER_COPY.signOutFailed)).not.toBeOnTheScreen();

    // The check found the same session still live, so the shared phase is idle again.
    await view.update({ account: ACCOUNT, onSignOut, phase: 'idle' });

    expect(screen.getByText(ONBOARDING_HEADER_COPY.signOutFailed)).toBeOnTheScreen();
    expect(screen.queryByText(ONBOARDING_HEADER_COPY.signOutUnknown)).not.toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  });

  it.each([
    ['sending', ONBOARDING_HEADER_COPY.signingOut],
    ['checking', ONBOARDING_HEADER_COPY.checkingStatus],
  ] as const)('announces the %s phase and refuses a second press', async (phase, message) => {
    const onSignOut = jest.fn(async () => true);
    await openAccountDialog({ account: ACCOUNT, onSignOut, phase });

    expect(screen.getByText(message)).toBeOnTheScreen();
    await fireEvent.press(
      screen.getAllByRole('button', { name: /Sign out|Check sign-out status/ })[0]!
    );
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it('clears the failure message when the dialog is closed and reopened', async () => {
    await openAccountDialog({ account: ACCOUNT, onSignOut: async () => false, phase: 'idle' });
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText(ONBOARDING_HEADER_COPY.signOutFailed);

    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Account' }));

    expect(screen.queryByText(ONBOARDING_HEADER_COPY.signOutFailed)).not.toBeOnTheScreen();
  });
});
