import { act, fireEvent, render as renderNative, screen } from '@testing-library/react-native';

import { authClient } from '@/lib/authClient';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { useLayoutEffect, type PropsWithChildren, type ReactElement } from 'react';
import { SESSION_CONFIRMATION_TIMEOUT_MS } from '@/lib/constants';
import { AccountSettingsScreen } from '@/screens/accountSettings/accountSettingsScreen';
import AccountSettingsRoute from '@/app/(workspace)/account-settings';
import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import {
  clearAllUnresolvedVerifications,
  isVerificationUnresolved,
  markVerificationUnresolved,
} from '@/screens/accountSettings/unresolvedVerifications';

type SessionUser = { id: string; email: string; emailVerified: boolean };
type MockSession = {
  data: { user: SessionUser; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
  refetch: jest.Mock;
};

const mockSession: { current: MockSession } = {
  current: { data: null, isPending: false, isRefetching: false, error: null, refetch: jest.fn() },
};

// Records every render's press handler per label so a test can fire a callback an older render retained.
let mockActualSession: MockSession | undefined;
const mockEmailAtomListeners = new Set<() => void>();
const mockPressHandlers: Record<string, (() => unknown)[]> = {};

jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress: () => unknown }) => {
      (mockPressHandlers[props.label] ??= []).push(props.onPress);
      return createElement(actual.Button, props);
    },
  };
});

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession.current,
    $store: {
      atoms: {
        session: {
          get: () => mockActualSession ?? mockSession.current,
          listen: (notify: () => void) => {
            mockEmailAtomListeners.add(notify);
            return () => {
              mockEmailAtomListeners.delete(notify);
            };
          },
        },
      },
    },
    emailOtp: {
      sendVerificationOtp: jest.fn(),
      verifyEmail: jest.fn(),
      requestEmailChange: jest.fn(),
      confirmEmailChange: jest.fn(),
    },
  },
}));

let proofFixture: ReturnType<typeof createRootSessionProofFixture>;
const render = (element: ReactElement) => renderNative(element, { wrapper: proofFixture.Wrapper });
const otp = jest.mocked(authClient.emailOtp);
const OK = { data: { success: true }, error: null } as never;

// Builds a coherent session snapshot for a synthetic user; no real account or mailbox is involved.
function setSession(
  overrides: Partial<SessionUser> = {},
  extra: Partial<MockSession> & { sessionId?: string } = {}
) {
  const { sessionId = 'session-1', ...rest } = extra;
  const refetch = rest.refetch ?? mockSession.current.refetch;
  const user = { id: 'user-1', email: 'current@example.com', emailVerified: false, ...overrides };
  mockSession.current = {
    data: { user, session: { id: sessionId, userId: user.id } },
    isPending: false,
    isRefetching: false,
    error: null,
    ...rest,
    refetch,
  };
}

// Returns a promise the test settles by hand, so late results can be ordered against user actions.
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Returns the press handler a given render of a button received; index -1 is the latest render.
const handlerOf = (label: string, index = -1) => mockPressHandlers[label].at(index)!;
// Fires a retained handler directly, as a native callback captured by an older render would.
const fire = (handler: () => unknown) =>
  act(async () => {
    await handler();
  });

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

describe('Account Settings email verification', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockEmailAtomListeners.clear();
    mockActualSession = undefined;
    proofFixture = createRootSessionProofFixture(() => mockSession.current);
    clearAllUnresolvedVerifications();
    Object.keys(mockPressHandlers).forEach((label) => delete mockPressHandlers[label]);
    setSession({}, { refetch: jest.fn().mockResolvedValue(undefined) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('refuses send and verify in the event-to-render gap, including changed email under the same session', async () => {
    otp.sendVerificationOtp.mockResolvedValue(OK);
    await render(<AccountSettingsScreen />);
    const oldSend = handlerOf('Send verification code');
    setSession({ email: 'changed@example.test' });
    await fire(oldSend);
    expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
    expect(otp.requestEmailChange).not.toHaveBeenCalled();
    setSession();
    await screen.rerender(<AccountSettingsScreen />);
    await press('Send verification code');
    await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
    const retainedVerify = handlerOf('Verify email');
    const retainedResend = handlerOf('Resend code');
    setSession({}, { sessionId: 'replacement-session' });
    await fire(retainedVerify);
    await fire(retainedResend);
    expect(otp.verifyEmail).not.toHaveBeenCalled();
    expect(otp.confirmEmailChange).not.toHaveBeenCalled();
    expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);
  });

  it('retires the same-tick A→B→A SDK proof even when the original session returns', async () => {
    await render(<AccountSettingsScreen />);
    const oldSend = handlerOf('Send verification code');
    await act(async () => {
      setSession({}, { sessionId: 'replacement-session' });
      proofFixture.notify();
      setSession();
      proofFixture.notify();
      await oldSend();
    });
    expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
  });

  it.each([
    ['email', { email: 'changed@example.test' }],
    ['verified state', { emailVerified: true }],
  ] as const)(
    'retires same-session %s ABA through actual SDK atom events',
    async (_label, change) => {
      otp.sendVerificationOtp.mockResolvedValue(OK);
      await render(<AccountSettingsScreen />);
      const oldSend = handlerOf('Send verification code');
      await act(async () => {
        setSession(change);
        mockEmailAtomListeners.forEach((notify) => notify());
        setSession();
        mockEmailAtomListeners.forEach((notify) => notify());
        await oldSend();
      });
      expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      const oldVerify = handlerOf('Verify email');
      const oldResend = handlerOf('Resend code');
      await act(async () => {
        setSession(change);
        mockEmailAtomListeners.forEach((notify) => notify());
        setSession();
        mockEmailAtomListeners.forEach((notify) => notify());
        await oldVerify();
        await oldResend();
      });
      expect(otp.verifyEmail).not.toHaveBeenCalled();
      expect(otp.confirmEmailChange).not.toHaveBeenCalled();
      expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);
    }
  );

  it('does not clear an unresolved verification from a stale verified hook snapshot', async () => {
    const original = {
      userId: 'user-1',
      sessionId: 'session-1',
      email: 'current@example.com',
      isEmailVerified: false,
    };
    markVerificationUnresolved(original);
    mockActualSession = mockSession.current;
    setSession({ emailVerified: true });
    await render(<AccountSettingsScreen />);
    expect(isVerificationUnresolved(original)).toBe(true);
    expect(screen.queryByText('current@example.com · Verified')).toBeNull();
    mockActualSession = undefined;
    await act(async () => mockEmailAtomListeners.forEach((notify) => notify()));
    await screen.rerender(<AccountSettingsScreen />);
    expect(isVerificationUnresolved(original)).toBe(false);
  });

  it('does not expose account email or OTP controls without the canonical root provider', async () => {
    await renderNative(<AccountSettingsScreen />);
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
    expect(screen.getByRole('progressbar')).toBeOnTheScreen();
    expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
    expect(otp.requestEmailChange).not.toHaveBeenCalled();
  });

  it.each([
    ['another account, unverified address', 'other-user', false],
    ['another account, verified address', 'other-user', true],
    ['same account, replacement session, unverified address', 'user-1', false],
    ['same account, replacement session, verified address', 'user-1', true],
  ] as const)(
    'does not display private email while the canonical root proves %s',
    async (_label, rootUserId, emailVerified) => {
      setSession({ emailVerified });
      const otherRoot = {
        ...mockSession.current,
        data: {
          user: { id: rootUserId, email: 'other@example.test', emailVerified: true },
          session: { id: 'other-session', userId: rootUserId },
        },
      };
      proofFixture = createRootSessionProofFixture(() => otherRoot);
      await render(<AccountSettingsRoute />);
      expect(screen.queryByText('current@example.com · Verified')).toBeNull();
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
      expect(screen.getByRole('progressbar')).toBeOnTheScreen();
      expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
      expect(otp.requestEmailChange).not.toHaveBeenCalled();
    }
  );

  it('hides the private address and retires retained sends during a root-only readiness gap, then restores the same account', async () => {
    const sdk = mockSession.current;
    let rootSnapshot = sdk;
    proofFixture = createRootSessionProofFixture(() => rootSnapshot);
    await render(<AccountSettingsRoute />);
    expect(screen.getByLabelText('Email address')).toHaveProp('value', 'current@example.com');
    const oldSend = handlerOf('Send verification code');
    await act(async () => {
      rootSnapshot = { ...sdk, isRefetching: true };
      proofFixture.notify();
      await oldSend();
    });
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
    expect(screen.getByRole('progressbar')).toBeOnTheScreen();
    expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
    await act(async () => {
      rootSnapshot = sdk;
      proofFixture.notify();
      await oldSend();
    });
    expect(screen.getByLabelText('Email address')).toHaveProp('value', 'current@example.com');
    expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
    otp.sendVerificationOtp.mockResolvedValue(OK);
    await press('Send verification code');
    expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);
  });

  it('opens the exact email view after the root commits its current proof in the parent layout', async () => {
    const authority = createRootSessionAuthority({
      get: () => mockSession.current,
      listen: () => () => undefined,
    });
    const proof = authority.getSnapshot();
    let committed = false;
    let leakedBeforeCommit = false;
    function ParentCommit({ children }: PropsWithChildren) {
      useLayoutEffect(() => {
        leakedBeforeCommit = Boolean(mockPressHandlers['Send verification code']?.length);
        committed = true;
        return () => {
          committed = false;
        };
      }, []);
      return (
        <RootSessionDispatchProvider
          proof={proof}
          isCurrent={(candidate) => committed && candidate === proof}
        >
          {children}
        </RootSessionDispatchProvider>
      );
    }
    await renderNative(<AccountSettingsRoute />, { wrapper: ParentCommit });
    expect(leakedBeforeCommit).toBe(false);
    expect(await screen.findByLabelText('Email address')).toHaveProp(
      'value',
      'current@example.com'
    );
    expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
  });

  describe('session readiness', () => {
    it('shows a loading state while the first session read is pending', async () => {
      mockSession.current = { ...mockSession.current, data: null, isPending: true };
      await render(<AccountSettingsScreen />);
      expect(screen.getByRole('progressbar')).toBeOnTheScreen();
      expect(screen.queryByLabelText('Email address')).toBeNull();
    });

    it('asks a guest to sign in without offering the email form', async () => {
      mockSession.current = { ...mockSession.current, data: null };
      await render(<AccountSettingsScreen />);
      expect(screen.getByText('Sign in to manage your email address.')).toBeOnTheScreen();
      expect(screen.queryByLabelText('Email address')).toBeNull();
    });

    it('defers an unreadable session to the root retry', async () => {
      const refetch = jest.fn().mockResolvedValue(undefined);
      mockSession.current = {
        data: null,
        isPending: false,
        isRefetching: false,
        error: new Error('x'),
        refetch,
      };
      await render(<AccountSettingsScreen />);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(refetch).not.toHaveBeenCalled();
      expect(screen.getByText('Could not check your session.')).toBeOnTheScreen();
    });

    it('shows a verified address from the session without offering a send', async () => {
      setSession({ emailVerified: true });
      await render(<AccountSettingsScreen />);
      expect(screen.getByText('current@example.com · Verified')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
    });
  });

  describe('verifying the current address', () => {
    it('shows Verified only after the refreshed session says so', async () => {
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockResolvedValue({ data: { status: true }, error: null } as never);
      const { refetch } = mockSession.current;

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      expect(otp.sendVerificationOtp).toHaveBeenCalledWith({ email: 'current@example.com' });
      expect(otp.requestEmailChange).not.toHaveBeenCalled();

      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');
      expect(otp.verifyEmail).toHaveBeenCalledWith({
        email: 'current@example.com',
        code: '123456',
      });
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
      expect(screen.queryByText(/Verified/)).toBeNull();

      setSession({ emailVerified: true }, { refetch });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByText('current@example.com · Verified')).toBeOnTheScreen();
    });

    it('reports an unconfirmed update when the session never refreshes, then recovers on check again', async () => {
      jest.useFakeTimers();
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockResolvedValue({ data: { status: true }, error: null } as never);
      const { refetch } = mockSession.current;

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_CONFIRMATION_TIMEOUT_MS);
      });
      expect(screen.getByRole('alert')).toHaveTextContent(/could not confirm/i);
      expect(screen.queryByRole('button', { name: 'Edit email address' })).toBeNull();
      expect(screen.queryByText(/Verified/)).toBeNull();

      await press('Check again');
      expect(refetch).toHaveBeenCalledTimes(2);
      setSession({ emailVerified: true }, { refetch });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByText('current@example.com · Verified')).toBeOnTheScreen();
    });

    it('keeps the code step and shows the server message when a code has expired', async () => {
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockResolvedValue({
        data: null,
        error: {
          error: { code: 'code_expired', message: 'That code has expired. Request a new one.' },
          status: 400,
          statusText: 'Bad Request',
        },
      } as never);

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      expect(
        await screen.findByText('That code has expired. Request a new one.')
      ).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Resend code' })).toBeEnabled();
      expect(mockSession.current.refetch).not.toHaveBeenCalled();
    });

    it('rejects a malformed code before any request is sent', async () => {
      otp.sendVerificationOtp.mockResolvedValue(OK);
      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '12');
      await press('Verify email');
      expect(screen.getByText('Enter the 6-digit code.')).toBeOnTheScreen();
      expect(otp.verifyEmail).not.toHaveBeenCalled();
    });
  });

  describe('replacing the address', () => {
    it('uses the session-bound endpoints and shows the new address only once the session holds it', async () => {
      otp.requestEmailChange.mockResolvedValue(OK);
      otp.confirmEmailChange.mockResolvedValue(OK);
      const { refetch } = mockSession.current;

      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'New@Example.com');
      await press('Send verification code');
      expect(otp.requestEmailChange).toHaveBeenCalledWith({ email: 'new@example.com' });
      expect(otp.sendVerificationOtp).not.toHaveBeenCalled();

      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');
      expect(otp.confirmEmailChange).toHaveBeenCalledWith({
        email: 'new@example.com',
        code: '123456',
      });
      expect(screen.queryByText('new@example.com · Verified')).toBeNull();

      setSession({ email: 'new@example.com', emailVerified: true }, { refetch });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByText('new@example.com · Verified')).toBeOnTheScreen();
    });

    it('rejects an invalid address without calling the API', async () => {
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'not-an-email');
      await press('Send verification code');
      expect(screen.getByText('Enter a valid email address.')).toBeOnTheScreen();
      expect(otp.requestEmailChange).not.toHaveBeenCalled();
      expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
    });

    it('shows a denial from the server and stays on address entry', async () => {
      otp.requestEmailChange.mockResolvedValue({
        data: null,
        error: {
          error: {
            code: 'email_already_registered',
            message: 'An account with this email already exists.',
          },
          status: 409,
          statusText: 'Conflict',
        },
      } as never);
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'taken@example.com');
      await press('Send verification code');
      expect(
        await screen.findByText('An account with this email already exists.')
      ).toBeOnTheScreen();
      expect(screen.queryByLabelText('Verification code')).toBeNull();
    });
  });

  describe('resend wait', () => {
    it('disables sending for the server wait, then releases it', async () => {
      jest.useFakeTimers();
      otp.sendVerificationOtp.mockResolvedValueOnce({
        data: null,
        error: {
          error: {
            code: 'resend_too_soon',
            message: 'Please wait before requesting another code.',
            retryAfterSeconds: 30,
          },
          status: 429,
          statusText: 'Too Many Requests',
        },
      } as never);

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      expect(screen.getByText('Please wait before requesting another code.')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeDisabled();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(30_000);
      });
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeEnabled();
    });

    it('does not apply a wait earned by one address to another', async () => {
      otp.sendVerificationOtp.mockResolvedValueOnce({
        data: null,
        error: {
          error: { code: 'resend_too_soon', message: 'Wait.', retryAfterSeconds: 30 },
          status: 429,
          statusText: 'Too Many Requests',
        },
      } as never);
      otp.requestEmailChange.mockResolvedValue(OK);

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'other@example.com');
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeEnabled();
      await press('Send verification code');
      expect(otp.requestEmailChange).toHaveBeenCalledWith({ email: 'other@example.com' });
    });
  });

  describe('stale results', () => {
    it('drops a late send for address B after the seller went back and sent to A', async () => {
      const toB = deferred<never>();
      const toA = deferred<never>();
      otp.requestEmailChange.mockReturnValueOnce(toB.promise);
      otp.sendVerificationOtp.mockReturnValueOnce(toA.promise);

      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await press('Cancel');
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'current@example.com');
      await press('Send verification code');
      expect(otp.sendVerificationOtp).toHaveBeenCalledWith({ email: 'current@example.com' });

      await act(async () => {
        toB.resolve(OK);
        await toB.promise;
      });
      expect(screen.queryByLabelText('Verification code')).toBeNull();

      await act(async () => {
        toA.resolve(OK);
        await toA.promise;
      });
      expect(screen.getByText('Enter the code sent to current@example.com.')).toBeOnTheScreen();
    });

    it('lets Cancel release a send that is still running', async () => {
      const pendingSend = deferred<never>();
      otp.sendVerificationOtp.mockReturnValueOnce(pendingSend.promise);

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      expect(screen.getByLabelText('Email address')).toBeDisabled();
      await press('Cancel');
      expect(screen.getByLabelText('Email address')).toBeEnabled();

      await act(async () => {
        pendingSend.resolve(OK);
        await pendingSend.promise;
      });
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeEnabled();
    });

    it('drops a late failure from an abandoned request without showing its error', async () => {
      const pendingSend = deferred<never>();
      otp.sendVerificationOtp.mockReturnValueOnce(pendingSend.promise);

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await press('Cancel');
      await act(async () => {
        pendingSend.resolve({ data: null, error: { status: 500 } } as never);
        await pendingSend.promise;
      });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('does not refresh the session or update state when the screen unmounts during a verify', async () => {
      const pendingVerify = deferred<never>();
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockReturnValueOnce(pendingVerify.promise);
      const { refetch } = mockSession.current;
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');
      await screen.unmount();

      await act(async () => {
        pendingVerify.resolve(OK);
        await pendingVerify.promise;
      });
      expect(refetch).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it('resets the flow and drops late results when the signed-in user changes', async () => {
      const pendingSend = deferred<never>();
      otp.sendVerificationOtp.mockReturnValueOnce(pendingSend.promise);

      await render(<AccountSettingsScreen />);
      await press('Send verification code');

      setSession({ id: 'user-2', email: 'second@example.com' });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByLabelText('Email address')).toHaveProp('value', 'second@example.com');
      expect(screen.getByLabelText('Email address')).toBeEnabled();

      await act(async () => {
        pendingSend.resolve(OK);
        await pendingSend.promise;
      });
      expect(screen.queryByLabelText('Verification code')).toBeNull();
    });

    it('discards a drafted code and recipient when the session address changes', async () => {
      otp.requestEmailChange.mockResolvedValue(OK);
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');

      setSession({ email: 'c@example.com' });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.getByLabelText('Email address')).toHaveProp('value', 'c@example.com');
    });

    it('returns to editable entry with the recipient kept when editing the address', async () => {
      otp.requestEmailChange.mockResolvedValue(OK);
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Edit email address');
      expect(screen.getByLabelText('Email address')).toHaveProp('value', 'b@example.com');
      expect(screen.queryByLabelText('Verification code')).toBeNull();
    });
  });

  describe('session identity and readiness', () => {
    // Walks to the code step for a replacement address, with the verify call left pending when asked.
    async function reachCodeStep() {
      otp.requestEmailChange.mockResolvedValue(OK);
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
    }

    it('drops the code step, recipient and retained callbacks when the same account signs in again', async () => {
      await reachCodeStep();
      const retainedVerify = handlerOf('Verify email');
      const retainedResend = handlerOf('Resend code');

      setSession({}, { sessionId: 'session-2' });
      await screen.rerender(<AccountSettingsScreen />);

      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.getByLabelText('Email address')).toHaveProp('value', 'current@example.com');
      await fire(retainedVerify);
      await fire(retainedResend);
      expect(otp.verifyEmail).not.toHaveBeenCalled();
      expect(otp.confirmEmailChange).not.toHaveBeenCalled();
      expect(otp.requestEmailChange).toHaveBeenCalledTimes(1);
    });

    it('ignores a send that was still running when the same account signed in again', async () => {
      const pendingSend = deferred<never>();
      otp.sendVerificationOtp.mockReturnValueOnce(pendingSend.promise);
      await render(<AccountSettingsScreen />);
      await press('Send verification code');

      setSession({}, { sessionId: 'session-2' });
      await screen.rerender(<AccountSettingsScreen />);
      await act(async () => {
        pendingSend.resolve(OK);
        await pendingSend.promise;
      });
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeEnabled();
    });

    it.each([
      [
        'the session belongs to another user',
        (data: NonNullable<MockSession['data']>) => {
          data.session.userId = 'someone-else';
        },
      ],
      [
        'the session has no id',
        (data: NonNullable<MockSession['data']>) => {
          data.session.id = '';
        },
      ],
      [
        'the user has no email',
        (data: NonNullable<MockSession['data']>) => {
          data.user.email = '';
        },
      ],
    ])('fails closed without the form when %s', async (_name, corrupt) => {
      setSession();
      corrupt(mockSession.current.data!);
      await render(<AccountSettingsScreen />);
      expect(screen.getByRole('alert')).toHaveTextContent('Could not check your session.');
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(mockSession.current.refetch).not.toHaveBeenCalled();
    });

    it('fails closed when a coherent session turns incoherent mid-flow', async () => {
      await reachCodeStep();
      const retainedVerify = handlerOf('Verify email');
      mockSession.current.data!.session.userId = 'someone-else';
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      await fire(retainedVerify);
      expect(otp.confirmEmailChange).not.toHaveBeenCalled();
    });

    it('refuses callbacks retained after the screen unmounts', async () => {
      otp.sendVerificationOtp.mockResolvedValue(OK);
      await render(<AccountSettingsScreen />);
      const retainedSend = handlerOf('Send verification code');
      await screen.unmount();
      await fire(retainedSend);
      expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
      expect(otp.requestEmailChange).not.toHaveBeenCalled();
    });

    it.each([
      ['pending', { isPending: true }],
      ['refetching', { isRefetching: true }],
      ['failed', { error: new Error('offline') }],
    ])(
      "hides the form and refuses an older render's callback while the session is %s",
      async (_name, unsettled) => {
        otp.sendVerificationOtp.mockResolvedValue(OK);
        await render(<AccountSettingsScreen />);
        const retainedSend = handlerOf('Send verification code');

        mockSession.current = { ...mockSession.current, ...unsettled };
        await screen.rerender(<AccountSettingsScreen />);
        expect(screen.queryByLabelText('Email address')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
        await fire(retainedSend);
        expect(otp.sendVerificationOtp).not.toHaveBeenCalled();

        mockSession.current = {
          ...mockSession.current,
          isPending: false,
          isRefetching: false,
          error: null,
        };
        await screen.rerender(<AccountSettingsScreen />);
        await fire(retainedSend);
        expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
        await press('Send verification code');
        expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);
      }
    );

    it('defers retry to the root when the retained session errored', async () => {
      await render(<AccountSettingsScreen />);
      mockSession.current = { ...mockSession.current, error: new Error('offline') };
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByRole('alert')).toHaveTextContent('Could not check your session.');
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(mockSession.current.refetch).not.toHaveBeenCalled();
    });

    it('does not show a retained verified status while the session is refreshing', async () => {
      setSession({ emailVerified: true });
      await render(<AccountSettingsScreen />);
      expect(screen.getByText('current@example.com · Verified')).toBeOnTheScreen();
      mockSession.current = { ...mockSession.current, isRefetching: true };
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.queryByText(/Verified/)).toBeNull();
      expect(screen.getByText('Checking your session…')).toBeOnTheScreen();
    });

    it('retires a running send and discards its result when the session stops being settled', async () => {
      const pendingSend = deferred<never>();
      otp.sendVerificationOtp.mockReturnValueOnce(pendingSend.promise);
      await render(<AccountSettingsScreen />);
      await press('Send verification code');

      mockSession.current = { ...mockSession.current, isRefetching: true };
      await screen.rerender(<AccountSettingsScreen />);
      mockSession.current = { ...mockSession.current, isRefetching: false };
      await screen.rerender(<AccountSettingsScreen />);
      await act(async () => {
        pendingSend.resolve(OK);
        await pendingSend.promise;
      });
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.getByLabelText('Email address')).toBeEnabled();
    });

    it('clears a typed code when the session stops being settled, keeping the recipient', async () => {
      await reachCodeStep();
      mockSession.current = { ...mockSession.current, isRefetching: true };
      await screen.rerender(<AccountSettingsScreen />);
      mockSession.current = { ...mockSession.current, isRefetching: false };
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByLabelText('Verification code')).toHaveProp('value', '');
    });

    it('keeps the flow across renders when the client hands out a fresh namespace object on every access', async () => {
      // Better Auth returns a new path proxy for each `authClient.emailOtp` read, so identity must never be bound to it.
      const original = authClient.emailOtp;
      Object.defineProperty(authClient, 'emailOtp', {
        configurable: true,
        get: () => ({ ...original }),
      });
      try {
        otp.requestEmailChange.mockResolvedValue(OK);
        await render(<AccountSettingsScreen />);
        await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
        await press('Send verification code');
        await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
        await screen.rerender(<AccountSettingsScreen />);
        expect(screen.getByLabelText('Verification code')).toHaveProp('value', '123456');
      } finally {
        Object.defineProperty(authClient, 'emailOtp', {
          configurable: true,
          writable: true,
          value: original,
        });
      }
    });
  });

  describe('verify and session reconcile', () => {
    it('blocks edit, resend and new writes while a verify is running, even from a live callback', async () => {
      const pendingVerify = deferred<never>();
      otp.requestEmailChange.mockResolvedValue(OK);
      otp.confirmEmailChange.mockReturnValueOnce(pendingVerify.promise);
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      expect(screen.getByRole('button', { name: 'Edit email address' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Resend code' })).toBeDisabled();
      await fire(handlerOf('Edit email address'));
      await fire(handlerOf('Resend code'));
      await fire(handlerOf('Verify email'));
      expect(screen.getByText('Enter the code sent to b@example.com.')).toBeOnTheScreen();
      expect(otp.requestEmailChange).toHaveBeenCalledTimes(1);
      expect(otp.confirmEmailChange).toHaveBeenCalledTimes(1);

      await act(async () => {
        pendingVerify.resolve(OK);
        await pendingVerify.promise;
      });
      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Edit email address' })).toBeNull();
    });

    it.each([
      ['refetching', { isRefetching: true }],
      ['pending', { isPending: true }],
      ['failed', { error: new Error('stale cached auth error') }],
    ])(
      'hides the recipient and code but keeps a running verify while the session is %s',
      async (_name, unsettled) => {
        const pendingVerify = deferred<never>();
        otp.requestEmailChange.mockResolvedValue(OK);
        otp.confirmEmailChange.mockReturnValueOnce(pendingVerify.promise);
        await render(<AccountSettingsScreen />);
        await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
        await press('Send verification code');
        await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
        await press('Verify email');

        mockSession.current = { ...mockSession.current, ...unsettled };
        await screen.rerender(<AccountSettingsScreen />);
        expect(screen.queryByLabelText('Verification code')).toBeNull();
        expect(screen.queryByText(/b@example\.com/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Verify email' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit email address' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Resend code' })).toBeNull();

        // The internal phase survived the hidden period, so the form returns locked, not reset.
        mockSession.current = {
          ...mockSession.current,
          isPending: false,
          isRefetching: false,
          error: null,
        };
        await screen.rerender(<AccountSettingsScreen />);
        expect(screen.getByLabelText('Verification code')).toHaveProp('editable', false);
        expect(screen.getByRole('button', { name: 'Edit email address' })).toBeDisabled();
        await fire(handlerOf('Verify email'));
        expect(otp.confirmEmailChange).toHaveBeenCalledTimes(1);

        await act(async () => {
          pendingVerify.resolve(OK);
          await pendingVerify.promise;
        });
        expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
        expect(mockSession.current.refetch).toHaveBeenCalledTimes(1);
      }
    );

    it('lands a verify result that arrives while the session is hidden as a confirmation, not a reset', async () => {
      const pendingVerify = deferred<never>();
      otp.requestEmailChange.mockResolvedValue(OK);
      otp.confirmEmailChange.mockReturnValueOnce(pendingVerify.promise);
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      mockSession.current = { ...mockSession.current, error: new Error('stale') };
      await screen.rerender(<AccountSettingsScreen />);
      await act(async () => {
        pendingVerify.resolve(OK);
        await pendingVerify.promise;
      });
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Edit email address' })).toBeNull();
      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
    });

    it('drops a verify result when the account changes while it runs', async () => {
      const pendingVerify = deferred<never>();
      otp.requestEmailChange.mockResolvedValue(OK);
      otp.confirmEmailChange.mockReturnValueOnce(pendingVerify.promise);
      const { refetch } = mockSession.current;
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      setSession({}, { sessionId: 'session-2' });
      await screen.rerender(<AccountSettingsScreen />);
      await act(async () => {
        pendingVerify.resolve(OK);
        await pendingVerify.promise;
      });
      expect(refetch).not.toHaveBeenCalled();
      expect(screen.queryByText('Confirming your email address…')).toBeNull();
      expect(screen.getByLabelText('Email address')).toBeEnabled();
    });
  });

  describe('ambiguous verify outcomes', () => {
    // Walks to the code step for the current address so the verify call decides the outcome.
    async function reachVerify() {
      otp.sendVerificationOtp.mockResolvedValue(OK);
      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
    }

    // Asserts that no new intent can be expressed, from the screen or from a retained callback.
    async function expectNoNewIntent() {
      for (const label of [
        'Verify email',
        'Resend code',
        'Edit email address',
        'Send verification code',
      ]) {
        expect(screen.queryByRole('button', { name: label })).toBeNull();
      }
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.queryByLabelText('Email address')).toBeNull();
    }

    it('keeps blocked and reconciles when the response is lost after the server committed', async () => {
      jest.useFakeTimers();
      otp.verifyEmail.mockRejectedValueOnce(new Error('connection reset'));
      await reachVerify();
      const retainedVerify = handlerOf('Verify email');
      const retainedResend = handlerOf('Resend code');
      const retainedEdit = handlerOf('Edit email address');
      const { refetch } = mockSession.current;

      await press('Verify email');
      expect(otp.verifyEmail).toHaveBeenCalledTimes(1);
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
      await expectNoNewIntent();
      await fire(retainedVerify);
      await fire(retainedResend);
      await fire(retainedEdit);
      expect(otp.verifyEmail).toHaveBeenCalledTimes(1);
      expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);

      // The session never reflects it: still no way back to a new intent, only another check.
      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_CONFIRMATION_TIMEOUT_MS);
      });
      await expectNoNewIntent();
      expect(screen.getByRole('button', { name: 'Check again' })).toBeOnTheScreen();

      // The committed change is then read back from the session.
      setSession({ emailVerified: true }, { refetch });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByText('current@example.com · Verified')).toBeOnTheScreen();
    });

    it.each([
      ['a 500 with an unknown code', { code: 'unknown', message: 'Something went wrong.' }, 500],
      ['a 503 carrying a definitive-looking code', { code: 'invalid_code', message: 'x' }, 503],
      ['a 4xx with an unrecognised code', { code: 'unknown', message: 'Teapot.' }, 418],
      ['a network-error envelope', { code: 'network_error', message: 'Offline.' }, 0],
    ])(
      'treats %s as ambiguous and demands session reconciliation',
      async (_name, envelope, status) => {
        otp.verifyEmail.mockResolvedValueOnce({
          data: null,
          error: { error: envelope, status, statusText: 'x' },
        } as never);
        await reachVerify();
        await press('Verify email');

        expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
        expect(mockSession.current.refetch).toHaveBeenCalledTimes(1);
        await expectNoNewIntent();
      }
    );

    it('treats an error without any status or envelope as ambiguous', async () => {
      otp.verifyEmail.mockResolvedValueOnce({ data: null, error: {} } as never);
      await reachVerify();
      await press('Verify email');
      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
      await expectNoNewIntent();
    });

    it.each([
      ['invalid_code', 400, 'That code is not correct. Check it and try again.'],
      ['email_already_registered', 409, 'An account with this email already exists.'],
      ['too_many_attempts', 429, 'Too many attempts. Please wait and try again.'],
    ])(
      'returns to the code step only for a definitive %s refusal',
      async (code, status, message) => {
        otp.verifyEmail.mockResolvedValueOnce({
          data: null,
          error: { error: { code, message }, status, statusText: 'x' },
        } as never);
        await reachVerify();
        await press('Verify email');

        expect(await screen.findByText(message)).toBeOnTheScreen();
        expect(screen.getByLabelText('Verification code')).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Verify email' })).toBeEnabled();
        expect(mockSession.current.refetch).not.toHaveBeenCalled();
      }
    );

    it('applies the same rule to the replacement-address confirmation', async () => {
      otp.requestEmailChange.mockResolvedValue(OK);
      otp.confirmEmailChange.mockRejectedValueOnce(new Error('connection reset'));
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
      await expectNoNewIntent();
      setSession({ email: 'b@example.com', emailVerified: true });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByText('b@example.com · Verified')).toBeOnTheScreen();
    });

    it('still lets a failed send return to entry, since a send changes nothing on the account', async () => {
      otp.sendVerificationOtp.mockRejectedValueOnce(new Error('connection reset'));
      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      expect(await screen.findByRole('alert')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeEnabled();
    });
  });

  describe('unresolved verification outliving the flow and the route', () => {
    // Starts a verify of the current address that stays pending, so its outcome is unknown when auth is lost.
    async function startPendingVerify() {
      const pendingVerify = deferred<never>();
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockReturnValueOnce(pendingVerify.promise);
      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');
      return pendingVerify;
    }

    // Asserts the screen offers no way to start a new write.
    function expectBlocked() {
      expect(screen.getByRole('alert')).toHaveTextContent(/could not confirm/i);
      for (const label of [
        'Verify email',
        'Resend code',
        'Edit email address',
        'Send verification code',
      ]) {
        expect(screen.queryByRole('button', { name: label })).toBeNull();
      }
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.queryByLabelText('Email address')).toBeNull();
    }

    it.each([
      ['no session data', (data: MockSession) => ({ ...data, data: null })],
      [
        'an incoherent session',
        (data: MockSession) => ({
          ...data,
          data: { ...data.data!, session: { ...data.data!.session, userId: 'someone-else' } },
        }),
      ],
    ])(
      'stays blocked when the same session returns after %s during a verify',
      async (_name, lose) => {
        const pendingVerify = await startPendingVerify();
        const { refetch } = mockSession.current;
        const original = mockSession.current;

        mockSession.current = lose(original);
        await screen.rerender(<AccountSettingsScreen />);
        expect(screen.queryByLabelText('Verification code')).toBeNull();

        mockSession.current = original;
        await screen.rerender(<AccountSettingsScreen />);
        expectBlocked();

        // The orphaned request finishing in any way changes nothing and starts nothing.
        await act(async () => {
          pendingVerify.resolve(OK);
          await pendingVerify.promise;
        });
        expectBlocked();
        expect(refetch).not.toHaveBeenCalled();
        expect(otp.verifyEmail).toHaveBeenCalledTimes(1);
        expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);
      }
    );

    it('does not let an orphaned definitive refusal unlock the restored identity', async () => {
      const pendingVerify = await startPendingVerify();
      const original = mockSession.current;
      mockSession.current = { ...original, data: null };
      await screen.rerender(<AccountSettingsScreen />);
      mockSession.current = original;
      await screen.rerender(<AccountSettingsScreen />);

      await act(async () => {
        pendingVerify.resolve({
          data: null,
          error: {
            error: { code: 'invalid_code', message: 'Nope.' },
            status: 400,
            statusText: 'x',
          },
        } as never);
        await pendingVerify.promise;
      });
      expectBlocked();
    });

    it('stays blocked when the UNCONFIRMED screen is left and reopened, until the session proves it', async () => {
      jest.useFakeTimers();
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockRejectedValueOnce(new Error('connection reset'));
      const { refetch } = mockSession.current;
      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_CONFIRMATION_TIMEOUT_MS);
      });
      expectBlocked();

      await screen.unmount();
      await render(<AccountSettingsScreen />);
      expectBlocked();
      await press('Check again');
      expect(refetch).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(otp.verifyEmail).toHaveBeenCalledTimes(1);
      expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);

      // Only a settled session showing the address verified ends the block.
      setSession({ emailVerified: true }, { refetch });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByText('current@example.com · Verified')).toBeOnTheScreen();
    });

    it('keeps blocking while the restored session is unsettled and offers no form', async () => {
      await startPendingVerify();
      const original = mockSession.current;
      mockSession.current = { ...original, data: null };
      await screen.rerender(<AccountSettingsScreen />);
      mockSession.current = { ...original, isRefetching: true };
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      mockSession.current = original;
      await screen.rerender(<AccountSettingsScreen />);
      expectBlocked();
    });

    it('blocks a second co-mounted instance of the screen once any instance has a verify outstanding', async () => {
      const pendingVerify = deferred<never>();
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockReturnValueOnce(pendingVerify.promise);
      await render(
        <>
          <AccountSettingsScreen />
          <AccountSettingsScreen />
        </>
      );
      const pressAt = (name: string, index: number) =>
        fireEvent.press(screen.getAllByRole('button', { name })[index]);
      // Each press moves one instance to its code step, so the next instance is again the first send button.
      await pressAt('Send verification code', 0);
      await pressAt('Send verification code', 0);
      for (const index of [0, 1]) {
        await fireEvent.changeText(screen.getAllByLabelText('Verification code')[index], '123456');
      }
      expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(2);

      await pressAt('Verify email', 0);
      expect(otp.verifyEmail).toHaveBeenCalledTimes(1);

      await pressAt('Verify email', 1);
      await pressAt('Resend code', 1);
      expect(otp.verifyEmail).toHaveBeenCalledTimes(1);
      expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(2);
      expect(otp.requestEmailChange).not.toHaveBeenCalled();

      await pressAt('Edit email address', 1);
      await pressAt('Send verification code', 0);
      expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(2);
      expect(otp.verifyEmail).toHaveBeenCalledTimes(1);
    });

    it("isolates a truly new session id and ignores the old flow's callbacks", async () => {
      const pendingVerify = await startPendingVerify();
      const retainedVerify = handlerOf('Verify email');
      const original = mockSession.current;
      mockSession.current = { ...original, data: null };
      await screen.rerender(<AccountSettingsScreen />);

      setSession({}, { sessionId: 'session-2' });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByLabelText('Email address')).toBeEnabled();
      expect(screen.queryByRole('alert')).toBeNull();

      await act(async () => {
        pendingVerify.resolve(OK);
        await pendingVerify.promise;
      });
      await fire(retainedVerify);
      expect(otp.verifyEmail).toHaveBeenCalledTimes(1);
      expect(mockSession.current.refetch).not.toHaveBeenCalled();

      await press('Send verification code');
      expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(2);
    });

    it('isolates a different account without reusing the earlier block', async () => {
      await startPendingVerify();
      mockSession.current = { ...mockSession.current, data: null };
      await screen.rerender(<AccountSettingsScreen />);
      setSession({ id: 'user-2', email: 'second@example.com' }, { sessionId: 'session-9' });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByLabelText('Email address')).toHaveProp('value', 'second@example.com');
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeEnabled();
    });

    it('releases a definitive refusal from the live flow so the reopened screen can retry', async () => {
      otp.sendVerificationOtp.mockResolvedValue(OK);
      otp.verifyEmail.mockResolvedValueOnce({
        data: null,
        error: { error: { code: 'invalid_code', message: 'Nope.' }, status: 400, statusText: 'x' },
      } as never);
      await render(<AccountSettingsScreen />);
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');
      expect(await screen.findByText('Nope.')).toBeOnTheScreen();

      await screen.unmount();
      await render(<AccountSettingsScreen />);
      expect(screen.getByLabelText('Email address')).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeEnabled();
    });

    it('ends the block when the session address changes, and does not carry it back to the old address', async () => {
      jest.useFakeTimers();
      otp.requestEmailChange.mockResolvedValue(OK);
      otp.confirmEmailChange.mockRejectedValueOnce(new Error('connection reset'));
      const { refetch } = mockSession.current;
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'b@example.com');
      await press('Send verification code');
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');
      expect(screen.getByText('Confirming your email address…')).toBeOnTheScreen();

      setSession({ email: 'b@example.com', emailVerified: true }, { refetch });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByText('b@example.com · Verified')).toBeOnTheScreen();

      // The same session later reads as the first address again: the earlier unknown outcome is long settled.
      setSession({ email: 'current@example.com' }, { refetch });
      await screen.rerender(<AccountSettingsScreen />);
      expect(screen.getByLabelText('Email address')).toBeEnabled();
    });
  });

  it('ignores a second press while a send is already running', async () => {
    const pendingSend = deferred<never>();
    otp.sendVerificationOtp.mockReturnValue(pendingSend.promise);
    await render(<AccountSettingsScreen />);
    await press('Send verification code');
    await press('Send verification code');
    expect(otp.sendVerificationOtp).toHaveBeenCalledTimes(1);
  });
});
