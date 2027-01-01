import { ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { OnboardingHeaderActions } from '@/workspaces/onboardingHeaderActions';

const mockActions = new Map<string, () => void>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Button: (props: { label?: string; onPress?: () => void }) => {
      if (props.label && props.onPress) mockActions.set(props.label, props.onPress);
      return <actual.Button {...props} />;
    },
  };
});

const account = { name: 'TEST-ONLY seller', email: 'seller@example.test' };
const themeStorage = { read: async () => null, write: async () => undefined };
async function openDialog(onSignOut: () => Promise<boolean>) {
  await render(
    <ThemeModeProvider storage={themeStorage}>
      <OnboardingHeaderActions account={account} onSignOut={onSignOut} signOutPhase="idle" />
    </ThemeModeProvider>
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Account' }));
}

afterEach(() => mockActions.clear());

it('retires a retained sign-out confirmation synchronously on Cancel', async () => {
  const onSignOut = jest.fn(async () => false);
  await openDialog(onSignOut);
  const retained = mockActions.get('Sign out');
  const cancel = mockActions.get('Cancel');
  expect(retained).toBeDefined();
  expect(cancel).toBeDefined();
  // A delayed callback can run in the same turn before Cancel has committed the closed dialog.
  await act(async () => {
    cancel?.();
    retained?.();
  });
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
});

it('does not let an old dismissal or sign-out confirmation act on a reopened dialog', async () => {
  const onSignOut = jest.fn(async () => false);
  await openDialog(onSignOut);
  const retained = mockActions.get('Sign out');
  const oldCancel = mockActions.get('Cancel');
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Account' }));
  await act(async () => {
    oldCancel?.();
    retained?.();
  });
  expect(onSignOut).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
  expect(onSignOut).toHaveBeenCalledTimes(1);
});

it('admits just one confirmation when two callbacks run before the busy render', async () => {
  const resolvers: ((value: boolean) => void)[] = [];
  const onSignOut = jest.fn(
    () =>
      new Promise<boolean>((done) => {
        resolvers.push(done);
      })
  );
  await openDialog(onSignOut);
  const confirm = mockActions.get('Sign out');
  await act(async () => {
    confirm?.();
    confirm?.();
  });
  const attempts = onSignOut.mock.calls.length;
  await act(async () => resolvers.forEach((resolve) => resolve(false)));
  expect(attempts).toBe(1);
});
