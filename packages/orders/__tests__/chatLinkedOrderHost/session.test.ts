import { CHAT_ORDER_REFUSALS } from '../../src/chatLinkedOrder';
import { CHAT_HOST_REFUSALS, createChatLinkedOrderSession } from '../../src/chatLinkedOrderHost';
import {
  buildDeferred,
  buildHost,
  flush,
  launchReady,
  phaseOf,
  press,
  reviewAndAttach,
} from '../utils/chatHostHarness';
import {
  buildDetail,
  buildManualInput,
  CONVERSATION_ID,
  CUSTOMER_ID,
  OTHER_CONVERSATION_ID,
  OTHER_CUSTOMER_ID,
} from '../utils/chatOrderFixtures';

describe('hard-false gate and explicit intent', () => {
  it('refuses every launch by default before any read, opening or ask', () => {
    const host = buildHost();
    const session = createChatLinkedOrderSession({
      actors: host.actors,
      readConversation: host.readConversation,
      nextOpenId: host.nextOpenId,
      recovery: host.recovery,
    });
    expect(session.launch(press('launch'), CONVERSATION_ID)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.DISABLED,
    });
    expect(host.nextOpenId).not.toHaveBeenCalled();
    expect(host.actors.current).not.toHaveBeenCalled();
    expect(host.actors.subscribe).not.toHaveBeenCalled();
    expect(host.readConversation).not.toHaveBeenCalled();
    expect(host.recovery.check).not.toHaveBeenCalled();
    expect(host.fetchMock).not.toHaveBeenCalled();
    expect(session.getView()).toEqual({ phase: 'idle' });
  });

  it('refuses a missing, forged, wrong-action or replayed intent', () => {
    const host = buildHost();
    const forged = {} as ReturnType<typeof press>;
    expect(host.session.launch(forged, CONVERSATION_ID)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.INTENT_INVALID,
    });
    expect(host.session.launch(press('review'), CONVERSATION_ID)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.INTENT_INVALID,
    });
    const intent = press('launch');
    expect(host.session.launch(intent, CONVERSATION_ID)).toMatchObject({ ok: true });
    expect(host.session.launch(intent, CONVERSATION_ID)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.INTENT_USED,
    });
    expect(host.nextOpenId).toHaveBeenCalledTimes(1);
  });

  it('refuses every launch while durable recovery does not exist', () => {
    const host = buildHost({ withRecovery: false });
    expect(host.session.launch(press('launch'), CONVERSATION_ID)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE,
    });
    expect(host.nextOpenId).not.toHaveBeenCalled();
    expect(host.readConversation).not.toHaveBeenCalled();
  });

  it.each(['', 'not-a-uuid', '00000000-0000-0000-0000-000000000000'])(
    'refuses the conversation id %j without a read',
    (id) => {
      const host = buildHost();
      expect(host.session.launch(press('launch'), id)).toMatchObject({
        reason: CHAT_HOST_REFUSALS.CONVERSATION_INVALID,
      });
      expect(host.readConversation).not.toHaveBeenCalled();
    }
  );
});

describe('launching from the current conversation read', () => {
  it('waits for the host proof, reads once, and exposes the real linked customer only', async () => {
    const host = buildHost();
    const launched = host.session.launch(press('launch'), CONVERSATION_ID.toUpperCase());
    if (!launched.ok) throw new Error('expected launch');
    expect(host.session.getView()).toEqual({
      phase: 'awaitingActor',
      openId: launched.openId,
      generation: launched.binding.generation,
    });
    expect(host.readConversation).not.toHaveBeenCalled();
    host.prove(launched.openId);
    await flush();
    expect(host.readConversation).toHaveBeenCalledTimes(1);
    expect(host.readConversation).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: CONVERSATION_ID })
    );
    expect(host.session.getView()).toEqual({
      phase: 'ready',
      openId: launched.openId,
      generation: launched.binding.generation,
      conversationId: CONVERSATION_ID,
      customer: { customerId: CUSTOMER_ID, displayName: 'TEST-ONLY Customer' },
      reviewed: false,
      attached: false,
    });
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('never invents a guest or new customer when the conversation has no linked customer', async () => {
    const host = buildHost();
    host.readConversation.mockResolvedValueOnce(buildDetail({ customer: null }));
    const launched = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove(launched.openId);
    await flush();
    expect(phaseOf(host.session.getView())).toBe(
      `refused:${CHAT_ORDER_REFUSALS.CUSTOMER_NOT_LINKED}`
    );
    expect(host.recovery.check).not.toHaveBeenCalled();
    expect(host.session.reviewDraft(press('review'), buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.RETIRED,
    });
  });

  it('refuses a read for another conversation, a failed read, and a not-ready actor', async () => {
    const other = buildHost();
    other.readConversation.mockResolvedValueOnce(buildDetail({ id: OTHER_CONVERSATION_ID }));
    const first = other.session.launch(press('launch'), CONVERSATION_ID);
    if (!first.ok) throw new Error('expected launch');
    other.prove(first.openId);
    await flush();
    expect(phaseOf(other.session.getView())).toBe(
      `refused:${CHAT_ORDER_REFUSALS.CONVERSATION_MISMATCH}`
    );

    const failed = buildHost();
    failed.readConversation.mockRejectedValueOnce(new Error('network'));
    const second = failed.session.launch(press('launch'), CONVERSATION_ID);
    if (!second.ok) throw new Error('expected launch');
    failed.prove(second.openId);
    await flush();
    expect(phaseOf(failed.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.READ_FAILED}`);

    const noWrite = buildHost();
    const third = noWrite.session.launch(press('launch'), CONVERSATION_ID);
    if (!third.ok) throw new Error('expected launch');
    noWrite.prove(third.openId, { canCreateOrder: false });
    await flush();
    expect(phaseOf(noWrite.session.getView())).toBe(
      `refused:${CHAT_ORDER_REFUSALS.WRITE_UNAVAILABLE}`
    );
    expect(noWrite.readConversation).not.toHaveBeenCalled();
  });

  it('refuses a proof for a different opening and waits while there is none', async () => {
    const host = buildHost();
    const launched = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove('TEST-ONLY-other-opening');
    await flush();
    expect(phaseOf(host.session.getView())).toBe('awaitingActor');
    expect(host.readConversation).not.toHaveBeenCalled();
  });

  it('refuses a launch whose durable recovery is pending, unavailable or throws', async () => {
    for (const verdict of ['pending', 'unavailable', 'throw'] as const) {
      const host = buildHost();
      const check = host.recovery.check as jest.Mock;
      if (verdict === 'throw') check.mockRejectedValueOnce(new Error('store down'));
      else check.mockResolvedValueOnce(verdict);
      const launched = host.session.launch(press('launch'), CONVERSATION_ID);
      if (!launched.ok) throw new Error('expected launch');
      host.prove(launched.openId);
      await flush();
      expect(phaseOf(host.session.getView())).toBe(
        verdict === 'pending'
          ? `refused:${CHAT_HOST_REFUSALS.RECOVERY_PENDING}`
          : `refused:${CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE}`
      );
      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({ customerId: CUSTOMER_ID, conversationId: CONVERSATION_ID }),
        expect.any(AbortSignal)
      );
    }
  });
});

describe('retiring old callbacks and scope', () => {
  it('ignores a read that lands after close, and aborts its signal', async () => {
    const host = buildHost();
    const gate = buildDeferred<unknown>();
    host.readConversation.mockImplementationOnce(() => gate.promise);
    const launched = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove(launched.openId);
    const signal = host.readConversation.mock.calls[0]?.[0] as unknown as { signal: AbortSignal };
    expect(signal.signal.aborted).toBe(false);
    host.session.close();
    expect(signal.signal.aborted).toBe(true);
    gate.resolve(buildDetail());
    await flush();
    expect(host.session.getView()).toEqual({ phase: 'closed' });
    expect(host.recovery.check).not.toHaveBeenCalled();
  });

  it('retires the earlier launch when a newer one opens, with a fresh unique opening', async () => {
    const host = buildHost();
    const gate = buildDeferred<unknown>();
    host.readConversation.mockImplementationOnce(() => gate.promise);
    const first = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!first.ok) throw new Error('expected launch');
    host.prove(first.openId);
    const second = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!second.ok) throw new Error('expected launch');
    expect(second.openId).not.toBe(first.openId);
    host.prove(second.openId);
    await flush();
    gate.resolve(
      buildDetail({ customer: { id: OTHER_CUSTOMER_ID, displayName: 'TEST-ONLY Late' } })
    );
    await flush();
    const view = host.session.getView();
    expect(view).toMatchObject({ phase: 'ready', openId: second.openId });
    expect(view).toMatchObject({ customer: { customerId: CUSTOMER_ID } });
  });

  it('refuses a reused opening id without retiring the live launch', async () => {
    const host = buildHost();
    const { openId } = await launchReady(host);
    host.nextOpenId.mockReturnValueOnce(openId);
    expect(host.session.launch(press('launch'), CONVERSATION_ID)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.OPENING_NOT_UNIQUE,
    });
    host.nextOpenId.mockReturnValueOnce('  ');
    expect(host.session.launch(press('launch'), CONVERSATION_ID)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.OPENING_NOT_UNIQUE,
    });
    expect(phaseOf(host.session.getView())).toBe('ready');
  });

  it.each([
    ['session', { sessionId: 'other-session' }],
    ['user', { userId: 'other-user' }],
    ['workspace', { workspaceId: '9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b' }],
    ['member', { memberId: 'd4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6f70' }],
    ['permission', { permissions: ['orders.read', 'inbox.read', 'products.read'] as const }],
    ['capability', { canCreateOrder: false }],
    ['currency', { currency: 'USD' }],
  ] as const)('retires a ready launch on a %s change, and never revives it', async (_, change) => {
    const host = buildHost();
    await launchReady(host);
    host.change({ ...change } as never);
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
    host.change({}); // back to the original scope: A to B to A
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
    expect(host.session.reviewDraft(press('review'), buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.RETIRED,
    });
  });

  it('catches an A-to-B-to-A change that never notified, through the source counter', async () => {
    const host = buildHost();
    await launchReady(host);
    host.change({ sessionId: 'other-session' }, true);
    host.change({ sessionId: 'session' }, true);
    expect(host.session.reviewDraft(press('review'), buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE,
    });
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
  });

  it('retires a launch that changed scope while its read was in flight', async () => {
    const host = buildHost();
    const gate = buildDeferred<unknown>();
    host.readConversation.mockImplementationOnce(() => gate.promise);
    const launched = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove(launched.openId);
    host.change({ sessionId: 'other-session' }, true);
    host.change({ sessionId: 'session' }, true);
    gate.resolve(buildDetail());
    await flush();
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
    expect(host.recovery.check).not.toHaveBeenCalled();
  });

  it('stops listening to the host after a launch is retired', async () => {
    const host = buildHost();
    await launchReady(host);
    expect(host.listeners.size).toBe(1);
    host.session.close();
    expect(host.listeners.size).toBe(0);
  });
});

describe('explicit review bound to the exact input, then attach', () => {
  it('attaches only the reviewed payload with the verified conversation, once', async () => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    const result = await reviewAndAttach(host, input);
    expect(result).toEqual({ ok: true, input: { ...input, conversationId: CONVERSATION_ID } });
    expect(input).not.toHaveProperty('conversationId');
    expect(host.session.getView()).toMatchObject({ reviewed: false, attached: true });
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.ALREADY_ATTACHED,
    });
    expect(host.session.reviewDraft(press('review'), input)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.ALREADY_ATTACHED,
    });
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('requires a review, a fresh review after any edit, and refuses a changed payload', async () => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_ORDER_REFUSALS.REVIEW_REQUIRED,
    });
    expect(host.session.reviewDraft(press('review'), input)).toEqual({ ok: true });
    expect(host.session.getView()).toMatchObject({ reviewed: true });
    const edited = buildManualInput({ shippingMinor: 7000 });
    expect(await host.session.attachForSubmit(press('create'), edited)).toMatchObject({
      reason: CHAT_ORDER_REFUSALS.REVIEW_MISMATCH,
    });
    expect(host.session.getView()).toMatchObject({ reviewed: false, attached: false });
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_ORDER_REFUSALS.REVIEW_REQUIRED,
    });
  });

  it('keeps the linked customer, conversation and currency immutable', async () => {
    const host = buildHost();
    await launchReady(host);
    expect(
      host.session.reviewDraft(press('review'), buildManualInput({ customerId: OTHER_CUSTOMER_ID }))
    ).toMatchObject({ reason: CHAT_ORDER_REFUSALS.CUSTOMER_MISMATCH });
    expect(
      host.session.reviewDraft(
        press('review'),
        buildManualInput({ conversationId: OTHER_CONVERSATION_ID })
      )
    ).toMatchObject({ reason: CHAT_ORDER_REFUSALS.CONVERSATION_MISMATCH });
    expect(
      host.session.reviewDraft(press('review'), buildManualInput({ currency: 'USD' as never }))
    ).toMatchObject({ reason: CHAT_ORDER_REFUSALS.CURRENCY_MISMATCH });
  });

  it('refuses review and attach while the coordinator visit is not ready to submit', async () => {
    for (const status of [null, 'reconciliationRequired', 'uncertain', 'submitting', 'completed']) {
      const host = buildHost();
      await launchReady(host);
      host.submission.status = status as never;
      expect(host.session.reviewDraft(press('review'), buildManualInput())).toMatchObject({
        reason: CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY,
      });
    }
    const host = buildHost();
    await launchReady(host);
    host.session.reviewDraft(press('review'), buildManualInput());
    host.submission.status = 'reconciliationRequired';
    expect(await host.session.attachForSubmit(press('create'), buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY,
    });
  });

  it('drops a recorded review on discard, so a later attach needs a new review', async () => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    expect(host.session.getView()).toMatchObject({ reviewed: true });
    host.session.discardReview();
    expect(host.session.getView()).toMatchObject({ reviewed: false });
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_ORDER_REFUSALS.REVIEW_REQUIRED,
    });
    // An edit that returns to the reviewed input still needs a fresh review.
    expect(host.session.reviewDraft(press('review'), input)).toEqual({ ok: true });
    host.session.discardReview();
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_ORDER_REFUSALS.REVIEW_REQUIRED,
    });
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('works only from a ready launch and with a fresh press each time', async () => {
    const host = buildHost();
    expect(host.session.reviewDraft(press('review'), buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.RETIRED,
    });
    await launchReady(host);
    const intent = press('review');
    expect(host.session.reviewDraft(intent, buildManualInput())).toEqual({ ok: true });
    expect(host.session.reviewDraft(intent, buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.INTENT_USED,
    });
    expect(host.session.reviewDraft(press('create'), buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.INTENT_INVALID,
    });
    const create = press('create');
    expect(await host.session.attachForSubmit(create, buildManualInput())).toMatchObject({
      ok: true,
    });
    expect(await host.session.attachForSubmit(create, buildManualInput())).toMatchObject({
      reason: CHAT_HOST_REFUSALS.INTENT_USED,
    });
  });
});

describe('fresh capability and durable recovery at attach', () => {
  it('lets only one of two concurrent attaches through', async () => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    const gate = buildDeferred<void>();
    const refresh = host.refreshImpl.current;
    host.refreshImpl.current = async () => {
      await gate.promise;
      return refresh();
    };
    const first = host.session.attachForSubmit(press('create'), input);
    const second = await host.session.attachForSubmit(press('create'), input);
    expect(second).toMatchObject({ reason: CHAT_HOST_REFUSALS.ATTACH_IN_FLIGHT });
    gate.resolve();
    expect(await first).toMatchObject({ ok: true });
    expect(host.actors.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no proof', async () => null],
    [
      'a lost grant',
      async (host: ReturnType<typeof buildHost>) => ({
        actor: { ...host.state.actor!, canCreateOrder: false },
        epoch: host.state.epoch,
        ownChanges: 0,
      }),
    ],
    [
      'a changed currency',
      async (host: ReturnType<typeof buildHost>) => ({
        actor: { ...host.state.actor!, currency: 'USD' },
        epoch: host.state.epoch,
        ownChanges: 0,
      }),
    ],
    [
      'another member',
      async (host: ReturnType<typeof buildHost>) => ({
        actor: { ...host.state.actor!, memberId: 'd4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6f70' },
        epoch: host.state.epoch,
        ownChanges: 0,
      }),
    ],
  ])('refuses and retires when the fresh read returns %s', async (_, makeProof) => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    host.refreshImpl.current = () => makeProof(host) as never;
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE,
    });
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
  });

  it('refuses when the fresh read throws', async () => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    host.refreshImpl.current = async () => {
      throw new Error('offline');
    };
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE,
    });
  });

  it('refuses a late fresh read after close or a newer launch, returning no input', async () => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    const gate = buildDeferred<void>();
    const refresh = host.refreshImpl.current;
    host.refreshImpl.current = async () => {
      await gate.promise;
      return refresh();
    };
    const pending = host.session.attachForSubmit(press('create'), input);
    await flush();
    host.session.close();
    gate.resolve();
    expect(await pending).toEqual({ ok: false, reason: CHAT_HOST_REFUSALS.RETIRED });
  });

  it('refuses when durable recovery turns pending or unavailable after review', async () => {
    for (const verdict of ['pending', 'unavailable'] as const) {
      const host = buildHost();
      await launchReady(host);
      const input = buildManualInput();
      host.session.reviewDraft(press('review'), input);
      (host.recovery.check as jest.Mock).mockResolvedValueOnce(verdict);
      expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
        reason:
          verdict === 'pending'
            ? CHAT_HOST_REFUSALS.RECOVERY_PENDING
            : CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE,
      });
      expect(host.actors.refresh).not.toHaveBeenCalled();
    }
  });

  it('never sends anything and never touches an idempotency key', async () => {
    const host = buildHost();
    await launchReady(host);
    await reviewAndAttach(host);
    expect(host.fetchMock).not.toHaveBeenCalled();
  });
});

describe('actor epoch, held recovery and the own refresh', () => {
  it('retires on a notified epoch change even when the fingerprint is the same', async () => {
    const host = buildHost();
    await launchReady(host);
    host.change({});
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
  });

  it('retires a read in flight on a same-fingerprint epoch change', async () => {
    const host = buildHost();
    const gate = buildDeferred<unknown>();
    host.readConversation.mockImplementationOnce(() => gate.promise);
    const launched = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove(launched.openId);
    host.change({});
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
    gate.resolve(buildDetail());
    await flush();
    expect(host.recovery.check).not.toHaveBeenCalled();
  });

  it.each([
    ['unannounced', true, CHAT_HOST_REFUSALS.CAPABILITY_STALE],
    ['announced', false, CHAT_HOST_REFUSALS.RETIRED],
  ])(
    'refuses an %s external change that lands while recovery is held, before any refresh',
    async (_, silent, reason) => {
      const host = buildHost();
      await launchReady(host);
      const input = buildManualInput();
      host.session.reviewDraft(press('review'), input);
      const gate = buildDeferred<'clear'>();
      (host.recovery.check as jest.Mock).mockImplementationOnce(() => gate.promise);
      const pending = host.session.attachForSubmit(press('create'), input);
      await flush();
      host.change({}, silent);
      gate.resolve('clear');
      expect(await pending).toEqual({ ok: false, reason });
      expect(host.actors.refresh).not.toHaveBeenCalled();
      expect(phaseOf(host.session.getView())).toBe(
        `refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`
      );
    }
  );

  it('adopts the epoch only after its own refresh settles, then keeps guarding it', async () => {
    const host = buildHost();
    await launchReady(host);
    host.useOwnBumpRefresh();
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    const before = host.state.epoch;
    const result = await host.session.attachForSubmit(press('create'), input);
    expect(result).toMatchObject({ ok: true });
    expect(host.state.epoch).toBe(before + 1);
    expect(host.session.getView()).toMatchObject({ phase: 'ready', attached: true });
    // The adopted epoch is the live one: a later external change with the same fingerprint still retires.
    host.change({});
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an external change during the refresh', 2, 1],
    ['an own change count larger than the source moved', 1, 2],
    ['a negative own change count', 0, -1],
    ['a fractional own change count', 0, 0.5],
  ])('refuses and retires on %s', async (_, bumps, declared) => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    host.refreshImpl.current = async () => {
      host.state.epoch += bumps;
      return { actor: host.state.actor!, epoch: host.state.epoch, ownChanges: declared };
    };
    expect(await host.session.attachForSubmit(press('create'), input)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE,
    });
    expect(phaseOf(host.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
  });

  it('refuses a refresh whose epoch moved again before it was adopted', async () => {
    const host = buildHost();
    await launchReady(host);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    host.refreshImpl.current = async () => {
      host.state.epoch += 1;
      const proof = { actor: host.state.actor!, epoch: host.state.epoch, ownChanges: 1 };
      host.state.epoch += 1;
      return proof;
    };
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE,
    });
  });
});

describe('callbacks bound to the exact opening and live generation', () => {
  it('rejects every retained callback of an older launch without spending an intent', async () => {
    const host = buildHost();
    const first = await launchReady(host);
    const second = await launchReady(host);
    expect(second.binding.generation).toBeGreaterThan(first.binding.generation);
    const input = buildManualInput();
    const review = press('review');
    const create = press('create');
    expect(host.rawSession.reviewDraft(first.binding, review, input, () => 'ready')).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.RETIRED,
    });
    expect(
      await host.rawSession.attachForSubmit(first.binding, create, input, () => 'ready')
    ).toEqual({ ok: false, reason: CHAT_HOST_REFUSALS.RETIRED });
    host.rawSession.discardReview(first.binding);
    expect(host.rawSession.close(first.binding)).toBe(false);
    // The newer launch is untouched and the same intents still work for it.
    expect(host.session.getView()).toMatchObject({ phase: 'ready', openId: second.openId });
    expect(host.rawSession.reviewDraft(second.binding, review, input, () => 'ready')).toEqual({
      ok: true,
    });
    expect(
      await host.rawSession.attachForSubmit(second.binding, create, input, () => 'ready')
    ).toMatchObject({ ok: true });
  });

  it('rejects a binding with the right opening but another generation, or another opening', async () => {
    const host = buildHost();
    const { binding } = await launchReady(host);
    const input = buildManualInput();
    for (const forged of [
      { openId: binding.openId, generation: binding.generation + 1 },
      { openId: 'TEST-ONLY-other', generation: binding.generation },
    ]) {
      expect(host.rawSession.reviewDraft(forged, press('review'), input, () => 'ready')).toEqual({
        ok: false,
        reason: CHAT_HOST_REFUSALS.RETIRED,
      });
      expect(host.rawSession.close(forged)).toBe(false);
    }
    expect(host.session.getView()).toMatchObject({ phase: 'ready' });
  });

  it('closes only its own launch once, then rejects the retained binding', async () => {
    const host = buildHost();
    const { binding } = await launchReady(host);
    expect(host.rawSession.close(binding)).toBe(true);
    expect(host.session.getView()).toEqual({ phase: 'closed' });
    expect(host.rawSession.close(binding)).toBe(false);
    expect(
      host.rawSession.reviewDraft(binding, press('review'), buildManualInput(), () => 'ready')
    ).toMatchObject({ reason: CHAT_HOST_REFUSALS.RETIRED });
    expect(host.session.getView()).toEqual({ phase: 'closed' });
  });

  it('keeps a live but not yet ready launch at not_ready, and spends no intent there', async () => {
    const host = buildHost();
    const launched = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    const review = press('review');
    expect(
      host.rawSession.reviewDraft(launched.binding, review, buildManualInput(), () => 'ready')
    ).toMatchObject({ reason: CHAT_HOST_REFUSALS.NOT_READY });
    host.prove(launched.openId);
    await flush();
    expect(
      host.rawSession.reviewDraft(launched.binding, review, buildManualInput(), () => 'ready')
    ).toEqual({ ok: true });
  });

  it('refuses a launch-time result after the binding was retired by close', async () => {
    const host = buildHost();
    const { binding } = await launchReady(host);
    const input = buildManualInput();
    host.rawSession.reviewDraft(binding, press('review'), input, () => 'ready');
    const gate = buildDeferred<void>();
    const refresh = host.refreshImpl.current;
    host.refreshImpl.current = async () => {
      await gate.promise;
      return refresh();
    };
    const pending = host.rawSession.attachForSubmit(binding, press('create'), input, () => 'ready');
    await flush();
    expect(host.rawSession.close(binding)).toBe(true);
    gate.resolve();
    expect(await pending).toEqual({ ok: false, reason: CHAT_HOST_REFUSALS.RETIRED });
  });
});
