import { CHAT_HOST_REFUSALS, createChatLinkedOrderSession } from '../../src/chatLinkedOrderHost';
import { createOrderSubmission } from '../../src/createOrderSubmission';
import type { SubmissionScope } from '../../src/createOrderSubmission/types';
import {
  buildDeferred,
  buildHost,
  flush,
  launchReady,
  phaseOf,
  press,
  type Host,
} from '../utils/chatHostHarness';
import { buildManualInput, CUSTOMER_ID } from '../utils/chatOrderFixtures';
import { USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

const STALE = `refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`;

// Review and attach one input, returning the linked input the caller would dispatch.
async function attachLinked(host: Host) {
  const input = buildManualInput();
  expect(host.session.reviewDraft(press('review'), input)).toEqual({ ok: true });
  const attached = await host.session.attachForSubmit(press('create'), input);
  if (!attached.ok) throw new Error(`expected attach, got ${attached.reason}`);
  return attached.input;
}

describe('dispatch binding after attach (the attach-return to dispatch gap)', () => {
  it('clears the exact attached input once and refuses a second dispatch', async () => {
    const host = buildHost();
    await launchReady(host);
    const linked = await attachLinked(host);
    expect(host.session.confirmDispatch(linked)).toEqual({ ok: true });
    expect(host.session.confirmDispatch(linked)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.ALREADY_DISPATCHED,
    });
    expect(phaseOf(host.session.getView())).toBe(
      `refused:${CHAT_HOST_REFUSALS.ALREADY_DISPATCHED}`
    );
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses dispatch before any attach and for any input that is not the attached object', async () => {
    const host = buildHost();
    await launchReady(host);
    expect(host.session.confirmDispatch(buildManualInput())).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.DISPATCH_MISMATCH,
    });
    const second = buildHost();
    await launchReady(second);
    const linked = await attachLinked(second);
    // A deep-equal copy is not the attached object, so it cannot pass for it.
    expect(second.session.confirmDispatch({ ...linked })).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.DISPATCH_MISMATCH,
    });
    expect(phaseOf(second.session.getView())).toBe(
      `refused:${CHAT_HOST_REFUSALS.DISPATCH_MISMATCH}`
    );
  });

  it('refuses a mutated attached object even when its reference is unchanged', async () => {
    const host = buildHost();
    await launchReady(host);
    const linked = await attachLinked(host);
    delete linked.conversationId;
    expect(host.session.confirmDispatch(linked)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.DISPATCH_MISMATCH,
    });
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('retires before dispatch when the launch closes after the attach resolved', async () => {
    const host = buildHost();
    await launchReady(host);
    const linked = await attachLinked(host);
    host.session.close();
    expect(host.session.confirmDispatch(linked)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.RETIRED,
    });
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses when a silent same-fingerprint change lands after the attach resolved', async () => {
    const host = buildHost();
    await launchReady(host);
    const linked = await attachLinked(host);
    host.change({}, true);
    expect(host.session.confirmDispatch(linked)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE,
    });
    expect(phaseOf(host.session.getView())).toBe(STALE);
  });

  it('refuses when the actor is lost, A to B to A, or the client changes after the attach', async () => {
    const lost = buildHost();
    await launchReady(lost);
    const linkedLost = await attachLinked(lost);
    lost.change(null, true);
    expect(lost.session.confirmDispatch(linkedLost).ok).toBe(false);

    const aba = buildHost();
    await launchReady(aba);
    const linkedAba = await attachLinked(aba);
    aba.change({ workspaceId: 'TEST-ONLY-workspace-b' }, true);
    aba.change({ workspaceId: aba.state.actor!.workspaceId }, true);
    expect(aba.session.confirmDispatch(linkedAba).ok).toBe(false);
    expect(phaseOf(aba.session.getView())).toBe(STALE);
  });

  it('accepts after a refresh that declared its own change, and refuses a change after that', async () => {
    const host = buildHost();
    await launchReady(host);
    host.useOwnBumpRefresh();
    const linked = await attachLinked(host);
    // The earlier proof was superseded by the refresh; dispatch binds the adopted one, not the old epoch.
    expect(host.state.epoch).toBeGreaterThan(1);
    expect(host.session.confirmDispatch(linked)).toEqual({ ok: true });

    const stale = buildHost();
    await launchReady(stale);
    stale.useOwnBumpRefresh();
    const linkedStale = await attachLinked(stale);
    stale.change({}, true);
    expect(stale.session.confirmDispatch(linkedStale).ok).toBe(false);
  });

  it('refuses when the coordinator is no longer able to submit', async () => {
    const host = buildHost();
    await launchReady(host);
    const linked = await attachLinked(host);
    host.submission.status = 'submitting' as typeof host.submission.status;
    expect(host.session.confirmDispatch(linked)).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY,
    });
  });

  it('keeps a retained older binding from clearing or retiring a newer launch', async () => {
    const host = buildHost();
    const first = await launchReady(host);
    const linked = await attachLinked(host);
    const second = await launchReady(host);
    expect(first.binding).not.toEqual(second.binding);
    expect(host.rawSession.confirmDispatch(first.binding, linked, () => 'ready')).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.RETIRED,
    });
    expect(phaseOf(host.session.getView())).toBe('ready');
  });

  it('retires a held attach, then refuses dispatch with zero requests', async () => {
    const host = buildHost();
    await launchReady(host);
    const held = buildDeferred<{ epoch: number; ownChanges: number } | null>();
    host.refreshImpl.current = async () => {
      const result = await held.promise;
      return result ? { actor: host.state.actor!, ...result } : null;
    };
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    const pending = host.session.attachForSubmit(press('create'), input);
    await flush();
    host.session.close();
    held.resolve({ epoch: host.state.epoch, ownChanges: 0 });
    const attached = await pending;
    expect(attached).toEqual({ ok: false, reason: CHAT_HOST_REFUSALS.RETIRED });
    expect(host.session.confirmDispatch(buildManualInput()).ok).toBe(false);
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('with the real coordinator, a retire between attach and dispatch sends nothing and mints no key', async () => {
    const host = buildHost();
    const coordinator = createOrderSubmission();
    const createKey = jest.fn(() => 'TEST-ONLY-key-1');
    const { openId } = await launchReady(host);
    const scope: SubmissionScope = {
      sessionId: 'session',
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      customerId: CUSTOMER_ID,
      selectionId: '1',
      openId,
      permissions: ['orders.create', 'orders.read', 'inbox.read', 'products.read'],
      writeAccess: true,
    };
    const visit = coordinator.open(host.client, scope, createKey);
    host.readSubmissionStatus.mockImplementation(() => visit.getState().status);
    const linked = await attachLinked(host);
    // The press path: the attach has resolved; the scope changes before the caller reaches the dispatch.
    host.change({}, true);
    const cleared = host.session.confirmDispatch(linked);
    if (cleared.ok) await visit.submit(linked);
    expect(cleared.ok).toBe(false);
    expect(host.fetchMock).not.toHaveBeenCalled();
    expect(createKey).not.toHaveBeenCalled();
  });

  it('is unreachable from a session that was never enabled', () => {
    const host = buildHost();
    const session = createChatLinkedOrderSession({
      actors: host.actors,
      readConversation: host.readConversation,
      nextOpenId: host.nextOpenId,
      recovery: host.recovery,
    });
    const binding = { openId: 'TEST-ONLY-none', generation: 1 };
    expect(session.confirmDispatch(binding, buildManualInput(), () => 'ready')).toEqual({
      ok: false,
      reason: CHAT_HOST_REFUSALS.RETIRED,
    });
  });
});
