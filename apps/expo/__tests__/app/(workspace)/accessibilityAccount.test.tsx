// Accessibility acceptance for the mounted account surfaces: the /account-settings route (email verification) and the shell's
// account menu. It checks accessible names, hints, states, announced errors and the menu sheet's dismissal at wide and narrow
// widths. Better Auth is stood in for; no network or provider is used. React Native Testing Library reads the accessibility
// props the components declare; it is not a screen reader, a browser or a device.
import { OTP_LENGTH } from '@repo/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import AccountSettingsRoute from '@/app/(workspace)/account-settings';
import { authClient } from '@/lib/authClient';
import { AccountControl } from '@/shell/accountControl';
import { clearAllUnresolvedVerifications } from '@/screens/accountSettings/unresolvedVerifications';

import type { PropsWithChildren } from 'react';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { modalPropsAround } from '../../utils/fakeBrowser';
import { buildWindow } from '../../utils/quickEditFixtures';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
} from '../../utils/shellTestProviders';

const mockUseSession = jest.fn();
let sessionNumber = 0;

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
}));
const mockAccountApiClient = {};
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockAccountApiClient,
}));

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockUseSession(),
    $store: { atoms: { session: { get: () => mockUseSession(), listen: () => () => undefined } } },
    signOut: jest.fn(),
    emailOtp: {
      sendVerificationOtp: jest.fn(),
      verifyEmail: jest.fn(),
      requestEmailChange: jest.fn(),
      confirmEmailChange: jest.fn(),
    },
  },
}));

const sendVerificationOtp = jest.mocked(authClient.emailOtp.sendVerificationOtp);
const verifyEmail = jest.mocked(authClient.emailOtp.verifyEmail);
const requestEmailChange = jest.mocked(authClient.emailOtp.requestEmailChange);
const SENT = { data: { success: true }, error: null };

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');

type SessionResult = {
  data: {
    user: { id: string; name: string; email: string; emailVerified: boolean };
    session: { id: string; userId: string };
  } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
  refetch: jest.Mock;
};

/** A coherent, settled session for a synthetic user: the session names the same user id, as the account screen requires. */
function buildSession(
  overrides: Partial<SessionResult> & { emailVerified?: boolean; email?: string } = {}
): SessionResult {
  const { emailVerified = false, email = 'current@example.com', ...rest } = overrides;
  return {
    data: {
      user: { id: 'user-1', name: 'Asha Rao', email, emailVerified },
      session: { id: 'session-' + sessionNumber, userId: 'user-1' },
    },
    isPending: false,
    isRefetching: false,
    error: null,
    refetch: jest.fn().mockResolvedValue(undefined),
    ...rest,
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  sessionNumber += 1;
  clearAllUnresolvedVerifications();
  mockUseSession.mockReturnValue(buildSession());
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('Account settings route accessibility, %s layout (%ipx)', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('names the email field from its visible label, with the keyboard and autofill type that suit it', async () => {
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });

    const field = screen.getByLabelText('Email address');
    expect(field).toHaveProp('value', 'current@example.com');
    expect(field).toHaveProp('inputMode', 'email');
    expect(field).toHaveProp('autoComplete', 'email');
    expect(field).toHaveProp('autoCapitalize', 'none');
    expect(screen.getByRole('button', { name: 'Send verification code' })).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('announces an invalid address as an alert and sends nothing, then accepts a corrected one', async () => {
    requestEmailChange.mockResolvedValue(SENT);
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });

    await fireEvent.changeText(screen.getByLabelText('Email address'), 'not-an-email');
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email address.');
    expect(requestEmailChange).not.toHaveBeenCalled();
    expect(sendVerificationOtp).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Email address')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('Email address'), 'new@example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));
    expect(await screen.findByLabelText('Verification code')).toBeOnTheScreen();
    expect(requestEmailChange).toHaveBeenCalledWith({ email: 'new@example.com' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names the code field with a hint that says where the code went, and announces a short code as an alert', async () => {
    sendVerificationOtp.mockResolvedValue(SENT);
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));

    const code = await screen.findByLabelText('Verification code');
    expect(code).toHaveProp('accessibilityHint', 'Enter the code sent to current@example.com.');
    expect(code).toHaveProp('inputMode', 'numeric');
    expect(code).toHaveProp('autoComplete', 'one-time-code');
    expect(code).toHaveProp('maxLength', OTP_LENGTH);
    for (const name of ['Verify email', 'Resend code', 'Edit email address']) {
      expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    }

    await fireEvent.changeText(code, '123');
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      `Enter the ${OTP_LENGTH}-digit code.`
    );
    expect(verifyEmail).not.toHaveBeenCalled();
  });

  it('returns from code entry to the address field with no stale code or alert left behind', async () => {
    sendVerificationOtp.mockResolvedValue(SENT);
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));
    await fireEvent.changeText(await screen.findByLabelText('Verification code'), '12');
    await fireEvent.press(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByRole('alert')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Edit email address' }));

    expect(await screen.findByLabelText('Email address')).toHaveProp(
      'value',
      'current@example.com'
    );
    expect(screen.queryByLabelText('Verification code')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('marks the send busy and disabled, and the field read-only, while the request is in flight', async () => {
    let finishSend: (outcome: typeof SENT) => void = () => undefined;
    sendVerificationOtp.mockReturnValue(
      new Promise((resolve) => {
        finishSend = resolve;
      })
    );
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });

    // The press resolves only when the request does, so it is awaited after the in-flight state is checked.
    const pressed = fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));

    const send = await screen.findByRole('button', { name: 'Send verification code', busy: true });
    expect(send).toBeDisabled();
    const field = screen.getByLabelText('Email address');
    expect(field).toHaveProp('editable', false);
    expect(field.props.accessibilityState).toMatchObject({ disabled: true });
    // A second press while busy sends nothing more.
    await fireEvent.press(send);
    expect(sendVerificationOtp).toHaveBeenCalledTimes(1);

    await act(async () => finishSend(SENT));
    await pressed;
    expect(await screen.findByLabelText('Verification code')).toBeOnTheScreen();
  });

  it('announces a refused send as an alert and keeps the control available to try again', async () => {
    // The client resolves with the API envelope beside the HTTP status, as better-fetch merges it.
    const refusal = {
      data: null,
      error: {
        error: { code: 'resend_too_soon', message: 'Please wait before requesting another code.' },
        status: 429,
        statusText: 'Too Many Requests',
      },
    };
    sendVerificationOtp.mockResolvedValueOnce(refusal);
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please wait before requesting another code.'
    );
    expect(screen.getByRole('button', { name: 'Send verification code' })).not.toBeDisabled();
  });

  it('shows a verified address as plain text with no form control left to operate', async () => {
    mockUseSession.mockReturnValue(buildSession({ emailVerified: true }));
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });

    expect(screen.getByText('current@example.com · Verified')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('holds the send disabled with the wait stated as an alert when the server asks to retry later', async () => {
    const refusal = {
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
    };
    sendVerificationOtp.mockResolvedValueOnce(refusal);
    await render(<AccountSettingsRoute />, {
      wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Send verification code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please wait before requesting another code.'
    );
    expect(screen.getByRole('button', { name: 'Send verification code' })).toBeDisabled();
  });

  describe('when the session is not ready to authorise a change', () => {
    it('shows a labelled progress indicator while the first session read is pending, and no form', async () => {
      mockUseSession.mockReturnValue(buildSession({ data: null, isPending: true }));
      await render(<AccountSettingsRoute />, {
        wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
      });

      expect(screen.getByRole('progressbar')).toBeOnTheScreen();
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('announces a refreshing session politely and withdraws the form until it settles', async () => {
      mockUseSession.mockReturnValue(buildSession({ isRefetching: true }));
      await render(<AccountSettingsRoute />, {
        wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
      });

      const status = screen.getByRole('progressbar');
      expect(status).toHaveTextContent('Checking your session…');
      expect(status).toHaveProp('accessibilityLiveRegion', 'polite');
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('fails closed with an alert and defers unreadable session retry to the root', async () => {
      const session = buildSession({ data: null, error: new Error('TEST-ONLY session failure') });
      mockUseSession.mockReturnValue(session);
      await render(<AccountSettingsRoute />, {
        wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
      });

      expect(screen.getByRole('alert')).toHaveTextContent('Could not check your session.');
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(session.refetch).not.toHaveBeenCalled();
      expect(sendVerificationOtp).not.toHaveBeenCalled();
    });

    it('fails closed when the session and its user disagree, offering no form and sending nothing', async () => {
      const session = buildSession();
      session.data!.session.userId = 'someone-else';
      mockUseSession.mockReturnValue(session);
      await render(<AccountSettingsRoute />, {
        wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
      });

      expect(screen.getByRole('alert')).toHaveTextContent('Could not check your session.');
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Send verification code' })).toBeNull();
      expect(sendVerificationOtp).not.toHaveBeenCalled();
      expect(requestEmailChange).not.toHaveBeenCalled();
    });

    it('asks a signed-out visitor to sign in, as plain text and without a Retry', async () => {
      mockUseSession.mockReturnValue(buildSession({ data: null }));
      await render(<AccountSettingsRoute />, {
        wrapper: createRootSessionProofFixture(() => mockUseSession()).Wrapper,
      });

      expect(screen.getByText('Sign in to manage your email address.')).toBeOnTheScreen();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
    });
  });
});

describe('Account menu accessibility', () => {
  beforeEach(() => {
    Dimensions.set(buildWindow(390));
    mockUseSession.mockReturnValue(buildSession({ email: 'asha@example.test' }));
  });

  /** Renders the control inside the providers it reads in the shell. */
  async function renderAccountControl() {
    const { storage } = createMemoryStorage();
    const Shell = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });
    const fixture = createRootSessionProofFixture(() => mockUseSession());
    function wrapper({ children }: PropsWithChildren) {
      return (
        <fixture.Wrapper>
          <Shell>{children}</Shell>
        </fixture.Wrapper>
      );
    }
    await render(<AccountControl />, { wrapper });
  }

  it('reports whether its menu is open, opens a labelled modal sheet and closes it on the native back request or Close', async () => {
    await renderAccountControl();
    const trigger = () => screen.getByRole('button', { name: 'Account: Asha Rao' });
    expect(trigger()).toHaveProp(
      'accessibilityState',
      expect.objectContaining({ expanded: false })
    );

    await fireEvent.press(trigger());
    expect(
      screen.getByRole('button', { name: 'Account: Asha Rao', expanded: true })
    ).toBeOnTheScreen();
    const sheet = screen.getByLabelText('Account');
    expect(sheet).toHaveProp('accessibilityViewIsModal', true);
    expect(screen.getByRole('header', { name: 'Account' })).toBeOnTheScreen();
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeOnTheScreen();

    await act(async () => (modalPropsAround(sheet).onRequestClose as () => void)());
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Account: Asha Rao', expanded: false })
    ).toBeOnTheScreen();

    await fireEvent.press(trigger());
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('announces a refused sign out as an alert and leaves the account control usable', async () => {
    jest.mocked(authClient.signOut).mockResolvedValue({
      data: null,
      error: { status: 500, statusText: 'Server Error' },
    });
    await renderAccountControl();

    await fireEvent.press(screen.getByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign-out outcome is unknown. Check sign-out status before trying again.'
    );
    expect(screen.getByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
  });
});
