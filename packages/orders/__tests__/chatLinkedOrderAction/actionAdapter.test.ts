import { IDEMPOTENCY_KEY_HEADER } from '@repo/contracts';

import { createChatLinkedOrderAction } from '../../src/chatLinkedOrderAction';
import { CHAT_HOST_REFUSALS, createUserIntent } from '../../src/chatLinkedOrderHost';
import { createOrderSubmission } from '../../src/createOrderSubmission';
import type { SubmissionScope } from '../../src/createOrderSubmission/types';
import { buildHost, flush, type Host } from '../utils/chatHostHarness';
import {
  buildDetail,
  buildManualInput,
  CONVERSATION_ID,
  CUSTOMER_ID,
  OTHER_CONVERSATION_ID,
} from '../utils/chatOrderFixtures';
import { USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

const READY = () => 'ready' as const;

// A real session over fakes with the action adapter on top; nothing here creates or sends on its own.
function setup(options: Parameters<typeof buildHost>[0] = {}) {
  const host = buildHost(options);
  const adapter = createChatLinkedOrderAction(host.rawSession);
  return { host, adapter };
}

// Press Launch, let the guarded host prove its actor for that opening, and wait for the ready state.
async function launchReady(host: Host, adapter: ReturnType<typeof setup>['adapter']) {
  const launched = adapter.press(CONVERSATION_ID);
  if (!launched.ok) throw new Error(`expected launch, got ${launched.reason}`);
  host.prove(launched.openId);
  await flush();
  const state = adapter.getState();
  if (state.view.phase !== 'ready' || !state.seam) throw new Error('expected a ready launch');
  return { openId: launched.openId, seam: state.seam };
}

describe('chat-linked order action adapter', () => {
  it('starts idle with no opening and no seam', () => {
    const { adapter } = setup();
    expect(adapter.getState()).toEqual({ view: { phase: 'idle' }, openId: null, seam: null });
  });

  it('reads nothing and sends nothing until the host proves its actor, then exposes one locked seam', async () => {
    const { host, adapter } = setup();
    const launched = adapter.press(CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    expect(adapter.getState()).toMatchObject({
      view: { phase: 'awaitingActor' },
      openId: launched.openId,
      seam: null,
    });
    expect(host.readConversation).not.toHaveBeenCalled();
    host.prove(launched.openId);
    await flush();
    const state = adapter.getState();
    expect(state.view).toMatchObject({ phase: 'ready', reviewed: false, attached: false });
    expect(state.seam?.customerId).toBe(CUSTOMER_ID);
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the very same seam object across review changes, so the draft never retires itself', async () => {
    const { host, adapter } = setup();
    const { seam } = await launchReady(host, adapter);
    expect(seam.review(buildManualInput(), createUserIntent('review'), READY)).toBe(true);
    expect(adapter.getState().view).toMatchObject({ reviewed: true });
    expect(adapter.getState().seam).toBe(seam);
    seam.discard();
    expect(adapter.getState().view).toMatchObject({ reviewed: false });
    expect(adapter.getState().seam).toBe(seam);
  });

  it('notifies subscribers on change only and stops after unsubscribe', async () => {
    const { host, adapter } = setup();
    const listener = jest.fn();
    const stop = adapter.subscribe(listener);
    await launchReady(host, adapter);
    expect(listener).toHaveBeenCalled();
    const calls = listener.mock.calls.length;
    stop();
    adapter.close();
    expect(listener).toHaveBeenCalledTimes(calls);
  });

  it('refuses every press while the host gate is off, before any read', () => {
    const { host, adapter } = setup({ enabled: false });
    expect(adapter.press(CONVERSATION_ID)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.DISABLED,
    });
    expect(adapter.getState()).toMatchObject({
      view: { phase: 'refused', reason: CHAT_HOST_REFUSALS.DISABLED },
      openId: null,
      seam: null,
    });
    expect(host.nextOpenId).not.toHaveBeenCalled();
    expect(host.readConversation).not.toHaveBeenCalled();
  });

  it('refuses without a durable recovery store and invents none', () => {
    const { host, adapter } = setup({ withRecovery: false });
    expect(adapter.press(CONVERSATION_ID)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE,
    });
    expect(host.readConversation).not.toHaveBeenCalled();
  });

  it('refuses a placeholder or malformed conversation id', () => {
    const { adapter } = setup();
    expect(adapter.press('00000000-0000-0000-0000-000000000000')).toMatchObject({ ok: false });
    expect(adapter.press('not-a-uuid')).toMatchObject({
      reason: CHAT_HOST_REFUSALS.CONVERSATION_INVALID,
    });
  });

  it('refuses a conversation with no linked customer, with no guest or invented customer', async () => {
    const { host, adapter } = setup();
    host.readConversation.mockResolvedValue(buildDetail({ customer: null }));
    const launched = adapter.press(CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove(launched.openId);
    await flush();
    expect(adapter.getState()).toMatchObject({
      view: { phase: 'refused', reason: 'customer_not_linked' },
      openId: null,
      seam: null,
    });
  });

  it('refuses a pending recovery verdict and leaves no seam', async () => {
    const { host, adapter } = setup();
    host.recovery.check = jest.fn(async () => 'pending' as const);
    const launched = adapter.press(CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove(launched.openId);
    await flush();
    expect(adapter.getState()).toMatchObject({
      view: { phase: 'refused', reason: CHAT_HOST_REFUSALS.RECOVERY_PENDING },
      seam: null,
    });
  });

  it('retires the earlier launch on a new press, so a retained seam of the old one cannot act', async () => {
    const { host, adapter } = setup();
    const first = await launchReady(host, adapter);
    const second = adapter.press(OTHER_CONVERSATION_ID);
    if (!second.ok) throw new Error('expected launch');
    host.prove(second.openId);
    await flush();
    const input = buildManualInput();
    expect(first.seam.review(input, createUserIntent('review'), READY)).toBe(false);
    expect(await first.seam.attach(input, createUserIntent('create'), READY)).toBeNull();
    expect(first.seam.confirmDispatch(input, READY)).toBe(false);
    first.seam.discard();
    expect(adapter.getState().openId).toBe(second.openId);
    expect(adapter.getState().seam).not.toBe(first.seam);
  });

  it('ends an earlier launch when a later press is itself refused', async () => {
    const { host, adapter } = setup();
    const first = await launchReady(host, adapter);
    expect(adapter.press('not-a-uuid')).toMatchObject({ ok: false });
    expect(adapter.getState()).toMatchObject({
      view: { phase: 'refused' },
      openId: null,
      seam: null,
    });
    expect(first.seam.review(buildManualInput(), createUserIntent('review'), READY)).toBe(false);
  });

  it('close retires the launch for good and drops its seam', async () => {
    const { host, adapter } = setup();
    const { seam } = await launchReady(host, adapter);
    adapter.close();
    expect(adapter.getState()).toEqual({ view: { phase: 'closed' }, openId: null, seam: null });
    expect(seam.review(buildManualInput(), createUserIntent('review'), READY)).toBe(false);
    expect(await seam.attach(buildManualInput(), createUserIntent('create'), READY)).toBeNull();
    adapter.close();
    expect(adapter.getState().view).toEqual({ phase: 'closed' });
  });

  it('drops a conversation read that lands after close', async () => {
    const { host, adapter } = setup();
    let release!: (detail: unknown) => void;
    host.readConversation.mockImplementation(
      () => new Promise((resolve) => (release = resolve)) as Promise<unknown>
    );
    const launched = adapter.press(CONVERSATION_ID);
    if (!launched.ok) throw new Error('expected launch');
    host.prove(launched.openId);
    await flush();
    expect(adapter.getState().view.phase).toBe('reading');
    adapter.close();
    release(buildDetail());
    await flush();
    expect(adapter.getState()).toEqual({ view: { phase: 'closed' }, openId: null, seam: null });
  });

  it('a reused launch press proof is refused, so each press needs its own fresh intent', async () => {
    const { host, adapter } = setup();
    await launchReady(host, adapter);
    const reused = createUserIntent('launch');
    expect(host.rawSession.launch(reused, CONVERSATION_ID)).toMatchObject({ ok: true });
    expect(host.rawSession.launch(reused, CONVERSATION_ID)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.INTENT_USED,
    });
  });

  it('dispose closes the launch and stops listening to the session', async () => {
    const { host, adapter } = setup();
    const { seam } = await launchReady(host, adapter);
    const listener = jest.fn();
    adapter.subscribe(listener);
    adapter.dispose();
    expect(listener).toHaveBeenCalled();
    const calls = listener.mock.calls.length;
    host.rawSession.close({ openId: 'x', generation: 1 });
    expect(listener).toHaveBeenCalledTimes(calls);
    expect(seam.confirmDispatch(buildManualInput(), READY)).toBe(false);
  });

  describe('with the real submission coordinator', () => {
    // Open the coordinator visit for the locked customer, as the guarded draft does when it mounts.
    function openVisit(host: Host, openId: string, customerId: string) {
      const coordinator = createOrderSubmission();
      let keys = 0;
      const createKey = jest.fn(() => `TEST-ONLY-key-${++keys}`);
      const scope: SubmissionScope = {
        sessionId: 'session',
        userId: USER_ID,
        workspaceId: WORKSPACE_ID,
        customerId,
        selectionId: '1',
        openId,
        permissions: ['orders.create', 'orders.read', 'inbox.read', 'products.read'],
        writeAccess: true,
      };
      const visit = coordinator.open(host.client, scope, createKey);
      return { visit, createKey, status: () => visit.getState().status };
    }

    it('sends exactly one linked request with one key, only after review, attach and dispatch check', async () => {
      const { host, adapter } = setup();
      const { openId, seam } = await launchReady(host, adapter);
      const { visit, createKey, status } = openVisit(host, openId, seam.customerId);
      const input = buildManualInput();
      expect(seam.review(input, createUserIntent('review'), status)).toBe(true);
      const linked = await seam.attach(input, createUserIntent('create'), status);
      if (!linked) throw new Error('expected a linked input');
      expect(linked.conversationId).toBe(CONVERSATION_ID);
      expect(host.fetchMock).not.toHaveBeenCalled();
      expect(createKey).not.toHaveBeenCalled();
      expect(seam.confirmDispatch(linked, status)).toBe(true);
      expect(seam.confirmDispatch(linked, status)).toBe(false);
      host.fetchMock.mockRejectedValueOnce(new Error('connection dropped'));
      await visit.submit(linked);
      expect(host.fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = host.fetchMock.mock.calls[0]!;
      expect(JSON.parse(String(init?.body))).toMatchObject({
        customerId: CUSTOMER_ID,
        conversationId: CONVERSATION_ID,
      });
      expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe('TEST-ONLY-key-1');
      expect(await seam.attach(input, createUserIntent('create'), status)).toBeNull();
      expect(createKey).toHaveBeenCalledTimes(1);
    });

    it('refuses an attach for any input edited after the review', async () => {
      const { host, adapter } = setup();
      const { openId, seam } = await launchReady(host, adapter);
      const { status } = openVisit(host, openId, seam.customerId);
      const input = buildManualInput();
      expect(seam.review(input, createUserIntent('review'), status)).toBe(true);
      const edited = buildManualInput({
        lines: [{ ...input.lines[0]!, quantity: input.lines[0]!.quantity + 1 }],
      });
      expect(await seam.attach(edited, createUserIntent('create'), status)).toBeNull();
      expect(host.fetchMock).not.toHaveBeenCalled();
    });

    it('refuses the dispatch when the actor changes silently between attach and dispatch (same fingerprint)', async () => {
      const { host, adapter } = setup();
      const { openId, seam } = await launchReady(host, adapter);
      const { status } = openVisit(host, openId, seam.customerId);
      const input = buildManualInput();
      seam.review(input, createUserIntent('review'), status);
      const linked = await seam.attach(input, createUserIntent('create'), status);
      if (!linked) throw new Error('expected a linked input');
      host.change({}, true);
      expect(seam.confirmDispatch(linked, status)).toBe(false);
      expect(host.fetchMock).not.toHaveBeenCalled();
      expect(adapter.getState().view).toMatchObject({ phase: 'refused' });
    });

    it('refuses a review or create for another customer than the linked one', async () => {
      const { host, adapter } = setup();
      const { openId, seam } = await launchReady(host, adapter);
      const { status } = openVisit(host, openId, seam.customerId);
      const other = buildManualInput({ customerId: 'd4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6f70' });
      expect(seam.review(other, createUserIntent('review'), status)).toBe(false);
      expect(await seam.attach(other, createUserIntent('create'), status)).toBeNull();
    });
  });
});
