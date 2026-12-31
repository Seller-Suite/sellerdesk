import { createSignOutLifecycle, getSignOutLifecycle } from '@/auth/signOutLifecycle';

const SCOPE = { userId: 'synthetic-a', sessionId: 'session-a' };
const PROOF = {
  user: { id: SCOPE.userId },
  session: { id: SCOPE.sessionId, userId: SCOPE.userId },
};

function setup() {
  const lifecycle = createSignOutLifecycle(SCOPE);
  const deps = {
    send: jest.fn(),
    readSession: jest.fn(),
    isLive: jest.fn(() => true),
    onConfirmed: jest.fn(),
    refreshSession: jest.fn(),
  };
  return { lifecycle, deps };
}

describe('sign-out lifecycle', () => {
  it('shares one flight and clears only on acknowledged current success', async () => {
    const { lifecycle, deps } = setup();
    let settle!: (value: unknown) => void;
    deps.send.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      })
    );
    const first = lifecycle.signOut(deps);
    await lifecycle.signOut(deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(lifecycle.snapshot()).toBe('sending');
    settle({ data: { success: true }, error: null });
    await first;
    expect(lifecycle.snapshot()).toBe('confirmed');
    expect(deps.onConfirmed).toHaveBeenCalledTimes(1);
    expect(deps.refreshSession).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch if a synchronous sending notification retires the opening', async () => {
    const { lifecycle, deps } = setup();
    const unsubscribe = lifecycle.subscribe(() => {
      if (lifecycle.snapshot() === 'sending') deps.isLive.mockReturnValue(false);
    });
    await lifecycle.signOut(deps);
    unsubscribe();
    expect(deps.send).not.toHaveBeenCalled();
    expect(lifecycle.snapshot()).toBe('idle');
    expect(deps.onConfirmed).not.toHaveBeenCalled();
  });

  it('does not read or clear if a synchronous checking notification retires the opening', async () => {
    const { lifecycle, deps } = setup();
    deps.send.mockRejectedValue(new Error('synthetic network'));
    await lifecycle.signOut(deps);
    const unsubscribe = lifecycle.subscribe(() => {
      if (lifecycle.snapshot() === 'checking') deps.isLive.mockReturnValue(false);
    });
    await lifecycle.reconcile(deps);
    unsubscribe();
    expect(deps.readSession).not.toHaveBeenCalled();
    expect(lifecycle.snapshot()).toBe('unknown');
    expect(deps.onConfirmed).not.toHaveBeenCalled();
  });

  it('does not clear or refresh a new account after the old opening ended', async () => {
    const { lifecycle, deps } = setup();
    let settle!: (value: unknown) => void;
    deps.send.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      })
    );
    const first = lifecycle.signOut(deps);
    deps.isLive.mockReturnValue(false);
    settle({ data: { success: true }, error: null });
    await first;
    expect(deps.onConfirmed).not.toHaveBeenCalled();
    expect(deps.refreshSession).not.toHaveBeenCalled();
    expect(lifecycle.snapshot()).toBe('confirmed');
  });

  it.each([{ error: { status: 500 } }, { data: null }, { data: { success: false } }])(
    'does not resend an uncertain outcome %p until a fresh same-session proof',
    async (outcome) => {
      const { lifecycle, deps } = setup();
      deps.send.mockResolvedValue(outcome);
      await lifecycle.signOut(deps);
      expect(lifecycle.snapshot()).toBe('unknown');
      await lifecycle.signOut(deps);
      expect(deps.send).toHaveBeenCalledTimes(1);
      deps.readSession.mockResolvedValueOnce({ error: { status: 500 } });
      await lifecycle.reconcile(deps);
      expect(lifecycle.snapshot()).toBe('unknown');
      deps.readSession.mockResolvedValueOnce({ data: PROOF, error: null });
      await lifecycle.reconcile(deps);
      expect(lifecycle.snapshot()).toBe('idle');
      expect(deps.onConfirmed).not.toHaveBeenCalled();
      await lifecycle.signOut(deps);
      expect(deps.send).toHaveBeenCalledTimes(2);
    }
  );

  it('reconciles lost response with authoritative signed-out proof, not a second send', async () => {
    const { lifecycle, deps } = setup();
    deps.send.mockRejectedValue(new Error('synthetic network'));
    await lifecycle.signOut(deps);
    deps.readSession.mockResolvedValue({ data: null, error: null });
    await lifecycle.reconcile(deps);
    expect(lifecycle.snapshot()).toBe('confirmed');
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('rejects mismatched, missing and retired reconciliation proof', async () => {
    const { lifecycle, deps } = setup();
    deps.send.mockResolvedValue({ error: { status: 500 } });
    await lifecycle.signOut(deps);
    deps.readSession.mockResolvedValueOnce({
      data: { user: PROOF.user, session: { ...PROOF.session, userId: 'synthetic-b' } },
    });
    await lifecycle.reconcile(deps);
    expect(lifecycle.snapshot()).toBe('unknown');
    deps.readSession.mockResolvedValueOnce({});
    await lifecycle.reconcile(deps);
    expect(lifecycle.snapshot()).toBe('unknown');
    let finish!: (value: unknown) => void;
    deps.readSession.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const check = lifecycle.reconcile(deps);
    deps.isLive.mockReturnValue(false);
    finish({ data: PROOF });
    await check;
    expect(lifecycle.snapshot()).toBe('unknown');
    expect(deps.onConfirmed).not.toHaveBeenCalled();
  });

  it('shares same-session intents across controls, separates genuinely different sessions', () => {
    const transport = {};
    const a = getSignOutLifecycle(transport, SCOPE);
    expect(getSignOutLifecycle(transport, SCOPE)).toBe(a);
    expect(getSignOutLifecycle(transport, { ...SCOPE, sessionId: 'session-b' })).not.toBe(a);
    expect(getSignOutLifecycle({}, SCOPE)).not.toBe(a);
  });
});
