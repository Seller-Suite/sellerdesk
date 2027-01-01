// Accessibility contract of the account email screen: heading role, unique field names, announced states, field-linked errors,
// focus after a step change and reachable cancel/retry at wide and narrow widths. Better Auth is stood in for with synthetic,
// coherent sessions; no OTP is sent and no account is written. React Native Testing Library reads the accessibility props the
// components declare; it is not a screen reader, a browser or a device.
import { act, fireEvent, render as renderNative, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Dimensions, Platform, TextInput } from 'react-native';

import { authClient } from '@/lib/authClient';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import type { ReactElement } from 'react';
import { SESSION_CONFIRMATION_TIMEOUT_MS } from '@/lib/constants';
import { AccountSettingsScreen } from '@/screens/accountSettings/accountSettingsScreen';
import { ACCOUNT_EMAIL_STRINGS } from '@/screens/accountSettings/constants';
import { clearAllUnresolvedVerifications } from '@/screens/accountSettings/unresolvedVerifications';

import { buildWindow } from '../../utils/quickEditFixtures';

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

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession.current,
    $store: {
      atoms: { session: { get: () => mockSession.current, listen: () => () => undefined } },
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
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');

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

// Returns a promise the test settles by hand, so a running step can be observed before it ends.
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Builds the server refusal envelope the auth client returns for a failed verify.
function refusal(code: string, status: number, message = 'Refused.') {
  return { data: null, error: { error: { code, message }, status, statusText: 'x' } } as never;
}

// The native input mock shares one focus function; each call records the input it ran on.
const focusSpy = TextInput.prototype.focus as unknown as jest.Mock;
const focusedFieldNames = () =>
  focusSpy.mock.contexts.map(
    (input: { props: { accessibilityLabel?: string } }) => input.props.accessibilityLabel
  );

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const reachCodeStep = async () => {
  otp.sendVerificationOtp.mockResolvedValue(OK);
  await press('Send verification code');
};

beforeEach(() => {
  jest.resetAllMocks();
  proofFixture = createRootSessionProofFixture(() => mockSession.current);
  clearAllUnresolvedVerifications();
  setSession({}, { refetch: jest.fn().mockResolvedValue(undefined) });
});

afterEach(() => {
  jest.useRealTimers();
});

afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['wide', 1280],
  ['narrow', 360],
])('Account settings email accessibility, %s layout (%ipx)', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  describe('heading and field names', () => {
    it('exposes the title as a heading that does not repeat the email field name', async () => {
      await render(<AccountSettingsScreen />);

      expect(screen.getByRole('header', { name: ACCOUNT_EMAIL_STRINGS.title })).toBeOnTheScreen();
      expect(ACCOUNT_EMAIL_STRINGS.title).not.toBe('Email address');
      expect(screen.getAllByText('Email address')).toHaveLength(1);
      expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
    });

    it('names the code field uniquely and ties the recipient to it as its hint', async () => {
      await render(<AccountSettingsScreen />);
      await reachCodeStep();

      expect(screen.getByRole('header', { name: ACCOUNT_EMAIL_STRINGS.title })).toBeOnTheScreen();
      const field = screen.getByLabelText('Verification code');
      expect(field).toHaveProp('accessibilityHint', 'Enter the code sent to current@example.com.');
      expect(screen.queryByLabelText('Email address')).toBeNull();
    });

    it.each([
      ['signed out', () => (mockSession.current = { ...mockSession.current, data: null })],
      [
        'session unavailable',
        () =>
          (mockSession.current = {
            ...mockSession.current,
            data: null,
            error: new Error('synthetic'),
          }),
      ],
      ['verified', () => setSession({ emailVerified: true })],
    ])('keeps the heading when the screen is %s', async (_state, arrange) => {
      arrange();
      await render(<AccountSettingsScreen />);
      expect(screen.getByRole('header', { name: ACCOUNT_EMAIL_STRINGS.title })).toBeOnTheScreen();
    });
  });

  describe('session states', () => {
    it('announces an unreadable session as an alert without a direct stale SDK retry', async () => {
      const refetch = jest.fn().mockResolvedValue(undefined);
      mockSession.current = {
        data: null,
        isPending: false,
        isRefetching: false,
        error: new Error('synthetic'),
        refetch,
      };
      await render(<AccountSettingsScreen />);

      expect(screen.getByRole('alert')).toHaveTextContent(ACCOUNT_EMAIL_STRINGS.sessionUnavailable);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(refetch).not.toHaveBeenCalled();
    });

    it('announces a failed refresh of a held session as an alert without a direct stale SDK retry and no form', async () => {
      const refetch = jest.fn().mockResolvedValue(undefined);
      setSession({}, { error: new Error('synthetic'), refetch });
      await render(<AccountSettingsScreen />);

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(ACCOUNT_EMAIL_STRINGS.sessionUnavailable);
      expect(alert).toHaveProp('accessibilityLiveRegion', 'polite');
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(refetch).not.toHaveBeenCalled();
    });

    it('marks a session re-check as a busy, politely announced progress status rather than an alert', async () => {
      setSession({}, { isRefetching: true });
      await render(<AccountSettingsScreen />);

      const status = screen.getByRole('progressbar');
      expect(status).toHaveTextContent(ACCOUNT_EMAIL_STRINGS.checkingSession);
      expect(status).toHaveProp('accessibilityLiveRegion', 'polite');
      expect(status).toHaveProp('accessibilityState', { busy: true });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('marks the verified address as a polite live region and shows no form', async () => {
      setSession({ emailVerified: true });
      await render(<AccountSettingsScreen />);

      expect(screen.getByText('current@example.com · Verified')).toHaveProp(
        'accessibilityLiveRegion',
        'polite'
      );
      expect(screen.queryByLabelText('Email address')).toBeNull();
    });
  });

  describe('field errors', () => {
    it('links an invalid address to its field as the only alert and returns focus to it', async () => {
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'not-an-email');
      await press('Send verification code');

      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.');
      expect(screen.getByLabelText('Email address')).toHaveProp(
        'accessibilityHint',
        'Enter a valid email address.'
      );
      expect(focusedFieldNames()).toEqual(['Email address']);
      expect(otp.sendVerificationOtp).not.toHaveBeenCalled();
      expect(otp.requestEmailChange).not.toHaveBeenCalled();
    });

    it('links a malformed code to its field as the only alert and returns focus to it', async () => {
      await render(<AccountSettingsScreen />);
      await reachCodeStep();
      focusSpy.mockClear();
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '12');
      await press('Verify email');

      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByLabelText('Verification code')).toHaveProp(
        'accessibilityHint',
        'Enter the 6-digit code.'
      );
      expect(focusedFieldNames()).toEqual(['Verification code']);
      expect(otp.verifyEmail).not.toHaveBeenCalled();
    });

    it('links a definitive code refusal to the code field, keeps resend reachable and focuses the field', async () => {
      await render(<AccountSettingsScreen />);
      await reachCodeStep();
      otp.verifyEmail.mockResolvedValue(refusal('invalid_code', 400, 'That code is not correct.'));
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      focusSpy.mockClear();
      await press('Verify email');

      expect(await screen.findByRole('alert')).toHaveTextContent('That code is not correct.');
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByLabelText('Verification code')).toHaveProp(
        'accessibilityHint',
        'That code is not correct.'
      );
      expect(screen.getByRole('button', { name: 'Resend code' })).toBeEnabled();
      expect(focusedFieldNames()).toEqual(['Verification code']);
    });

    it('keeps a server refusal of a send as a standalone alert, not an invalid-field mark', async () => {
      otp.requestEmailChange.mockResolvedValue(
        refusal('email_already_registered', 409, 'An account with this email already exists.')
      );
      await render(<AccountSettingsScreen />);
      await fireEvent.changeText(screen.getByLabelText('Email address'), 'taken@example.com');
      await press('Send verification code');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'An account with this email already exists.'
      );
      expect(screen.getByLabelText('Email address')).not.toHaveProp(
        'accessibilityHint',
        'An account with this email already exists.'
      );
      expect(focusSpy).not.toHaveBeenCalled();
    });
  });

  describe('focus after a step change', () => {
    it('moves focus to the code field once the code has been sent', async () => {
      await render(<AccountSettingsScreen />);
      await reachCodeStep();

      expect(screen.getByLabelText('Verification code')).toBeOnTheScreen();
      expect(focusedFieldNames()).toEqual(['Verification code']);
    });

    it('moves focus back to the address field when the seller edits the address', async () => {
      await render(<AccountSettingsScreen />);
      await reachCodeStep();
      focusSpy.mockClear();
      await press('Edit email address');

      expect(screen.getByLabelText('Email address')).toBeOnTheScreen();
      expect(focusedFieldNames()).toEqual(['Email address']);
    });

    it('does not move focus when the screen first renders', async () => {
      await render(<AccountSettingsScreen />);
      expect(focusSpy).not.toHaveBeenCalled();
    });
  });

  describe('busy states, cancel and retry', () => {
    it('shows a busy send with a reachable cancel, and cancel returns to a usable, focused field', async () => {
      const pendingSend = deferred<never>();
      otp.sendVerificationOtp.mockReturnValueOnce(pendingSend.promise);
      await render(<AccountSettingsScreen />);
      await press('Send verification code');

      expect(screen.getByRole('button', { name: 'Send verification code' })).toBeBusy();
      expect(screen.getByLabelText('Email address')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();

      await press('Cancel');
      expect(screen.getByLabelText('Email address')).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(focusedFieldNames()).toEqual(['Email address']);

      await act(async () => {
        pendingSend.resolve(OK);
        await pendingSend.promise;
      });
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      expect(focusedFieldNames()).toEqual(['Email address']);
    });

    it('shows a busy verify with the code field and edit blocked, since the server may already have applied it', async () => {
      const pendingVerify = deferred<never>();
      otp.verifyEmail.mockReturnValueOnce(pendingVerify.promise);
      await render(<AccountSettingsScreen />);
      await reachCodeStep();
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      expect(screen.getByRole('button', { name: 'Verify email' })).toBeBusy();
      expect(screen.getByLabelText('Verification code')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Edit email address' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    });

    it('announces confirmation as busy progress, then an unconfirmed alert with a reachable check-again', async () => {
      jest.useFakeTimers();
      otp.verifyEmail.mockResolvedValue({ data: { status: true }, error: null } as never);
      const { refetch } = mockSession.current;
      await render(<AccountSettingsScreen />);
      await reachCodeStep();
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      await press('Verify email');

      const progress = screen.getByRole('progressbar');
      expect(progress).toHaveTextContent(ACCOUNT_EMAIL_STRINGS.confirming);
      expect(progress).toHaveProp('accessibilityLiveRegion', 'polite');
      expect(progress).toHaveProp('accessibilityState', { busy: true });
      expect(screen.queryByRole('alert')).toBeNull();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_CONFIRMATION_TIMEOUT_MS);
      });
      expect(screen.getByRole('alert')).toHaveTextContent(ACCOUNT_EMAIL_STRINGS.unconfirmed);
      expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByLabelText('Verification code')).toBeNull();
      await press('Check again');
      expect(refetch).toHaveBeenCalledTimes(2);
    });

    it('does not turn an ambiguous verify outcome into a field error or a focus move', async () => {
      otp.verifyEmail.mockResolvedValue(refusal('invalid_code', 503, 'Unavailable.'));
      await render(<AccountSettingsScreen />);
      await reachCodeStep();
      await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
      focusSpy.mockClear();
      await press('Verify email');

      expect(screen.getByRole('progressbar')).toHaveTextContent(ACCOUNT_EMAIL_STRINGS.confirming);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(focusSpy).not.toHaveBeenCalled();
    });
  });
});

describe('verified announcement', () => {
  let announce: jest.SpyInstance;

  beforeEach(() => {
    announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // Walks a synthetic verify to its confirming phase, then lets the refreshed session report the address as verified.
  async function verifyUntilSessionReportsVerified() {
    otp.verifyEmail.mockResolvedValue({ data: { status: true }, error: null } as never);
    const { refetch } = mockSession.current;
    await render(<AccountSettingsScreen />);
    await reachCodeStep();
    await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
    await press('Verify email');
    expect(announce).not.toHaveBeenCalled();
    setSession({ emailVerified: true }, { refetch });
    await screen.rerender(<AccountSettingsScreen />);
  }

  it('announces on iOS once the settled session reports the address verified', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    await verifyUntilSessionReportsVerified();

    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(ACCOUNT_EMAIL_STRINGS.verifiedAnnouncement);
  });

  it.each(['android', 'web'] as const)(
    'leaves %s to the live region and does not announce twice',
    async (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      await verifyUntilSessionReportsVerified();

      expect(announce).not.toHaveBeenCalled();
      expect(screen.getByText('current@example.com · Verified')).toHaveProp(
        'accessibilityLiveRegion',
        'polite'
      );
    }
  );

  it('announces nothing for an address that was already verified when the screen opened', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    setSession({ emailVerified: true });
    await render(<AccountSettingsScreen />);

    expect(announce).not.toHaveBeenCalled();
  });

  it('does not announce a verified status while the session is still refreshing', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    otp.verifyEmail.mockResolvedValue({ data: { status: true }, error: null } as never);
    const { refetch } = mockSession.current;
    await render(<AccountSettingsScreen />);
    await reachCodeStep();
    await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
    await press('Verify email');

    setSession({ emailVerified: true }, { refetch, isRefetching: true });
    await screen.rerender(<AccountSettingsScreen />);
    expect(announce).not.toHaveBeenCalled();
    expect(screen.queryByText(/Verified/)).toBeNull();
  });
});
