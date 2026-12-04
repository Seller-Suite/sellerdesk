import { AUTH_ROUTES } from '@/auth/constants';
import {
  navigateBackOr,
  readEmailParam,
  resolveRouteAccess,
  resolveSocialCallbackUrls,
  type BackNavigation,
} from '@/auth/utils';

describe('resolveRouteAccess', () => {
  it('lets a signed-out visitor reach only the auth group', () => {
    expect(
      resolveRouteAccess({
        hasSession: false,
        emailVerified: false,
        isAdmin: false,
        isAccountReadyHeld: false,
      })
    ).toEqual({ canUseWorkspace: false, canUseAdmin: false, canUseAuth: true });
  });

  it('lets a signed-in user with an unverified email into the workspace only', () => {
    expect(
      resolveRouteAccess({
        hasSession: true,
        emailVerified: false,
        isAdmin: true,
        isAccountReadyHeld: false,
      })
    ).toEqual({ canUseWorkspace: true, canUseAdmin: false, canUseAuth: false });
  });

  it('lets a verified user reach the workspace and not the auth group', () => {
    expect(
      resolveRouteAccess({
        hasSession: true,
        emailVerified: true,
        isAdmin: false,
        isAccountReadyHeld: false,
      })
    ).toEqual({ canUseWorkspace: true, canUseAdmin: false, canUseAuth: false });
  });

  it('lets a verified admin reach the admin area', () => {
    expect(
      resolveRouteAccess({
        hasSession: true,
        emailVerified: true,
        isAdmin: true,
        isAccountReadyHeld: false,
      })
    ).toEqual({ canUseWorkspace: true, canUseAdmin: true, canUseAuth: false });
  });

  it('keeps a freshly verified user in the auth group while the account-ready hold is active', () => {
    expect(
      resolveRouteAccess({
        hasSession: true,
        emailVerified: true,
        isAdmin: true,
        isAccountReadyHeld: true,
      })
    ).toEqual({ canUseWorkspace: false, canUseAdmin: false, canUseAuth: true });
  });
});

describe('readEmailParam', () => {
  it('returns a valid email in its normalised form', () => {
    expect(readEmailParam('  Asha@Example.com ')).toBe('asha@example.com');
  });

  it.each([
    ['an invalid address', 'not-an-email'],
    ['a missing value', undefined],
    ['a repeated parameter', ['asha@example.com', 'b@example.com']],
  ])('returns undefined for %s', (_label, value) => {
    expect(readEmailParam(value)).toBeUndefined();
  });
});

describe('navigateBackOr', () => {
  // Builds a navigation fake whose history depth is set by the test.
  function createNavigation(canGoBack: boolean): BackNavigation {
    return {
      canGoBack: jest.fn(() => canGoBack),
      back: jest.fn(),
      replace: jest.fn(),
    };
  }

  it('goes back when the stack has history', () => {
    const navigation = createNavigation(true);

    navigateBackOr(navigation, AUTH_ROUTES.SIGN_IN);

    expect(navigation.back).toHaveBeenCalledTimes(1);
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('replaces the screen with the fallback when there is no history', () => {
    const navigation = createNavigation(false);

    navigateBackOr(navigation, AUTH_ROUTES.SIGN_IN);

    expect(navigation.back).not.toHaveBeenCalled();
    expect(navigation.replace).toHaveBeenCalledWith(AUTH_ROUTES.SIGN_IN);
  });

  it('accepts the real router as its navigation', () => {
    const router: BackNavigation = {
      canGoBack: () => false,
      back: jest.fn(),
      replace: jest.fn(),
    };

    navigateBackOr(router, AUTH_ROUTES.FORGOT_PASSWORD);

    expect(router.replace).toHaveBeenCalledWith(AUTH_ROUTES.FORGOT_PASSWORD);
  });
});

describe('resolveSocialCallbackUrls', () => {
  it('uses relative paths on native so they resolve as deep links', () => {
    expect(resolveSocialCallbackUrls('ios', undefined)).toEqual({
      callbackURL: '/',
      errorCallbackURL: '/sign-in',
    });
  });

  it('uses absolute origin URLs on web', () => {
    expect(resolveSocialCallbackUrls('web', 'https://app.example.test')).toEqual({
      callbackURL: 'https://app.example.test/',
      errorCallbackURL: 'https://app.example.test/sign-in',
    });
  });

  it('falls back to relative paths on web when no origin is available', () => {
    expect(resolveSocialCallbackUrls('web', undefined)).toEqual({
      callbackURL: '/',
      errorCallbackURL: '/sign-in',
    });
  });
});
