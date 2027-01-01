import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import SignInRoute from '@/app/(auth)/sign-in';

const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockSend = jest.fn();
const mockVerify = jest.fn();
const mockSocial = jest.fn();
const SUCCESS = { error: null };
const guest = { data: null, isPending: false, isRefetching: false, error: null };
let sdkSnapshot: unknown = guest;
let fixture: ReturnType<typeof createRootSessionProofFixture>;
const mockPressHandlers = new Map<string, () => void | Promise<void>>();

// Record the actual feature control callbacks before the native host strips them; still render the real UI.
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Pressable: (props: ComponentProps<typeof actual.Pressable>) => {
      if (props.accessibilityLabel && typeof props.onPress === 'function') {
        mockPressHandlers.set(
          props.accessibilityLabel,
          props.onPress as () => void | Promise<void>
        );
      }
      return <actual.Pressable {...props} />;
    },
  };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, back: mockBack, canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    emailOtp: {
      sendSignInCode: (input: unknown) => mockSend(input),
      signIn: (input: unknown) => mockVerify(input),
    },
    signIn: { social: (input: unknown) => mockSocial(input) },
  },
}));
jest.mock('@/auth/hooks/useSocialProviders', () => ({
  useSocialProviders: () => ['google', 'facebook'],
}));
jest.mock('@/auth/clipboard', () => ({ pasteFromClipboard: async () => undefined }));

beforeEach(() => {
  jest.clearAllMocks();
  mockPressHandlers.clear();
  sdkSnapshot = guest;
  fixture = createRootSessionProofFixture(() => sdkSnapshot);
  mockSend.mockReset().mockResolvedValue(SUCCESS);
  mockVerify.mockReset().mockResolvedValue(SUCCESS);
  mockSocial.mockReset().mockResolvedValue(SUCCESS);
});

/** Uses the real route, feature UI and auth-action adapter above a synthetic Better Auth client. */
async function openCode(email: string) {
  await fireEvent.changeText(await screen.findByLabelText('Email address'), email);
  await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));
  await screen.findByText(`${email.toLowerCase()}.`);
}

/** Retains the actual rendered button callback, not a fake transport invocation. */
function pressHandler(name: string) {
  const handler = mockPressHandlers.get(name);
  if (!handler) throw new Error(`Missing current ${name} handler`);
  return handler;
}

it('binds one current code to its normalized address and navigates once on verification', async () => {
  await render(<SignInRoute />, { wrapper: fixture.Wrapper });
  await openCode('A@example.test');
  expect(mockSend).toHaveBeenCalledWith({ email: 'a@example.test' });
  await fireEvent.changeText(await screen.findByLabelText('Digit 1 of 6'), '123456');
  const verify = pressHandler('Verify and sign in');
  await act(async () => {
    await Promise.all([verify(), verify()]);
  });
  await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1));
  expect(mockVerify).toHaveBeenCalledTimes(1);
  expect(mockVerify).toHaveBeenCalledWith({ email: 'a@example.test', code: '123456' });
  expect(mockReplace).toHaveBeenCalledWith('/inbox');
  await act(async () => verify());
  expect(mockVerify).toHaveBeenCalledTimes(1);
});

it('does not send from a retained email control after an A to B to A edit, or from an old code opening', async () => {
  await render(<SignInRoute />, { wrapper: fixture.Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'a@example.test');
  const oldSend = pressHandler('Send sign-in code');
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.test');
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'a@example.test');
  await act(async () => oldSend());
  expect(mockSend).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Send sign-in code' }));
  await fireEvent.changeText(await screen.findByLabelText('Digit 1 of 6'), '123456');
  const oldVerify = pressHandler('Verify and sign in');
  await fireEvent.press(screen.getByRole('link', { name: 'Change email' }));
  await openCode('b@example.test');
  await act(async () => oldVerify());
  expect(mockVerify).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), '654321');
  await fireEvent.press(screen.getByRole('button', { name: 'Verify and sign in' }));
  expect(mockVerify).toHaveBeenCalledWith({ email: 'b@example.test', code: '654321' });
});

it('never overlaps social and email requests, or opens a challenge on uncertain delivery', async () => {
  let reject: (error: Error) => void = () => undefined;
  mockSend.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      })
  );
  await render(<SignInRoute />, { wrapper: fixture.Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'a@example.test');
  const send = pressHandler('Send sign-in code');
  const social = pressHandler('Continue with Google');
  let pending: Promise<void> | void = undefined;
  await act(async () => {
    pending = send();
    void social();
  });
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
  expect(mockSocial).not.toHaveBeenCalled();
  await act(async () => {
    reject(new Error('response lost'));
    await pending;
  });
  expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Digit 1 of 6')).toBeNull();
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
});

it('does not navigate when an accepted verify result arrives after the owning route left', async () => {
  let resolve: (value: typeof SUCCESS) => void = () => undefined;
  mockVerify.mockImplementationOnce(
    () =>
      new Promise((settle) => {
        resolve = settle;
      })
  );
  const old = await render(<SignInRoute />, { wrapper: fixture.Wrapper });
  await openCode('a@example.test');
  await fireEvent.changeText(await screen.findByLabelText('Digit 1 of 6'), '123456');
  const verify = pressHandler('Verify and sign in');
  let pending: Promise<void> | void = undefined;
  await act(async () => {
    pending = verify();
  });
  await waitFor(() => expect(mockVerify).toHaveBeenCalledTimes(1));
  await old.unmount();
  await render(<SignInRoute />, { wrapper: fixture.Wrapper });
  await act(async () => {
    resolve(SUCCESS);
    await pending;
  });
  expect(mockReplace).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
});

it('rejects retained guest controls after direct SDK atom replacement before the React commit', async () => {
  await render(<SignInRoute />, { wrapper: fixture.Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'a@example.test');
  const send = pressHandler('Send sign-in code');
  const social = pressHandler('Continue with Google');
  await act(async () => {
    sdkSnapshot = {
      ...guest,
      data: { user: { id: 'new-user' }, session: { id: 'new-session', userId: 'new-user' } },
    };
    fixture.notify();
    await send();
    await social();
    sdkSnapshot = guest;
    fixture.notify();
    await send();
    await social();
  });
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockSocial).not.toHaveBeenCalled();
});

it('keeps the already-dispatched verify result through its expected guest refresh', async () => {
  let resolve: (value: typeof SUCCESS) => void = () => undefined;
  mockVerify.mockImplementationOnce(
    () =>
      new Promise((settle) => {
        resolve = settle;
      })
  );
  await render(<SignInRoute />, { wrapper: fixture.Wrapper });
  await openCode('a@example.test');
  await fireEvent.changeText(await screen.findByLabelText('Digit 1 of 6'), '123456');
  const verify = pressHandler('Verify and sign in');
  let pending: Promise<void> | void = undefined;
  await act(async () => {
    pending = verify();
  });
  await waitFor(() => expect(mockVerify).toHaveBeenCalledTimes(1));
  await act(async () => {
    sdkSnapshot = { ...guest, isRefetching: true };
    fixture.notify();
  });
  await act(async () => {
    resolve(SUCCESS);
    await pending;
  });
  expect(mockVerify).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledTimes(1);
});
