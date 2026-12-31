import { resolveSessionAuthority, resolveSettledRouteAccess } from '@/auth/utils';

const snapshot = { user: { id: 'user-a' }, session: { id: 'session-a', userId: 'user-a' } };
const settled = { isPending: false, isRefetching: false, error: null };

describe('session authority', () => {
  it('proves only a settled coherent signed-in identity', () => {
    expect(resolveSessionAuthority({ ...settled, data: snapshot })).toEqual({
      kind: 'signed-in',
      userId: 'user-a',
      sessionId: 'session-a',
    });
  });
  it.each([{ isPending: true }, { isRefetching: true }, { error: new Error('network') }])(
    'does not mistake cached or absent data for authority during %p',
    (flags) => {
      expect(resolveSessionAuthority({ ...settled, ...flags, data: snapshot })).toEqual({
        kind: 'unsettled',
      });
      expect(resolveSessionAuthority({ ...settled, ...flags, data: null })).toEqual({
        kind: 'unsettled',
      });
    }
  );
  it('distinguishes explicit signed-out null from missing or mismatched snapshots', () => {
    expect(resolveSessionAuthority({ ...settled, data: null })).toEqual({ kind: 'signed-out' });
    expect(resolveSessionAuthority(settled)).toEqual({ kind: 'unsettled' });
    expect(
      resolveSessionAuthority({
        ...settled,
        data: { ...snapshot, session: { ...snapshot.session, userId: 'user-b' } },
      })
    ).toEqual({ kind: 'unsettled' });
  });
});

describe('central settled route adapter', () => {
  it('does not authorize guest or workspace navigation while identity is unsettled', () => {
    expect(
      resolveSettledRouteAccess({ ...settled, data: snapshot, isRefetching: true })
    ).toBeUndefined();
    expect(
      resolveSettledRouteAccess({ ...settled, data: null, error: new Error('network') })
    ).toBeUndefined();
    expect(resolveSettledRouteAccess({ ...settled, data: null })).toEqual({
      canUseWorkspace: false,
      canUseAdmin: false,
      canUseAuth: true,
    });
  });
  it('preserves existing workspace and verified-admin rules', () => {
    expect(resolveSettledRouteAccess({ ...settled, data: snapshot })).toEqual({
      canUseWorkspace: true,
      canUseAdmin: false,
      canUseAuth: false,
    });
    expect(
      resolveSettledRouteAccess({
        ...settled,
        data: { ...snapshot, user: { ...snapshot.user, emailVerified: true, role: 'admin' } },
      })
    ).toEqual({
      canUseWorkspace: true,
      canUseAdmin: true,
      canUseAuth: false,
    });
    expect(
      resolveSettledRouteAccess({
        ...settled,
        data: { ...snapshot, user: { ...snapshot.user, emailVerified: false, role: 'admin' } },
      })?.canUseAdmin
    ).toBe(false);
  });
});
