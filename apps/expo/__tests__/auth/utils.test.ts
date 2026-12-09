import { resolveRouteAccess, resolveSocialCallbackUrls } from '@/auth/utils';

describe('resolveRouteAccess', () => {
  it('lets a signed-out visitor reach only the auth group', () => {
    expect(
      resolveRouteAccess({
        hasSession: false,
        emailVerified: false,
        isAdmin: false,
      })
    ).toEqual({ canUseWorkspace: false, canUseAdmin: false, canUseAuth: true });
  });

  it('lets a signed-in user with an unverified email into the workspace only', () => {
    expect(
      resolveRouteAccess({
        hasSession: true,
        emailVerified: false,
        isAdmin: true,
      })
    ).toEqual({ canUseWorkspace: true, canUseAdmin: false, canUseAuth: false });
  });

  it('lets a verified user reach the workspace and not the auth group', () => {
    expect(
      resolveRouteAccess({
        hasSession: true,
        emailVerified: true,
        isAdmin: false,
      })
    ).toEqual({ canUseWorkspace: true, canUseAdmin: false, canUseAuth: false });
  });

  it('lets a verified admin reach the admin area', () => {
    expect(
      resolveRouteAccess({
        hasSession: true,
        emailVerified: true,
        isAdmin: true,
      })
    ).toEqual({ canUseWorkspace: true, canUseAdmin: true, canUseAuth: false });
  });
});

describe('resolveSocialCallbackUrls', () => {
  it('uses relative paths on native so they resolve as deep links', () => {
    expect(resolveSocialCallbackUrls('ios', undefined)).toEqual({
      callbackURL: '/inbox',
      errorCallbackURL: '/sign-in',
    });
  });

  it('uses absolute origin URLs on web', () => {
    expect(resolveSocialCallbackUrls('web', 'https://app.example.test')).toEqual({
      callbackURL: 'https://app.example.test/inbox',
      errorCallbackURL: 'https://app.example.test/sign-in',
    });
  });

  it('falls back to relative paths on web when no origin is available', () => {
    expect(resolveSocialCallbackUrls('web', undefined)).toEqual({
      callbackURL: '/inbox',
      errorCallbackURL: '/sign-in',
    });
  });
});
