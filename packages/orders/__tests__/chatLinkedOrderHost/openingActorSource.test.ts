import type { ChatOrderActor } from '../../src/chatLinkedOrder';
import {
  CHAT_HOST_REFUSALS,
  createChatLinkedOrderSession,
  createOpeningActorSource,
} from '../../src/chatLinkedOrderHost';
import { buildDeferred, flush, phaseOf, press } from '../utils/chatHostHarness';
import { buildActor, buildClient, buildDetail, buildManualInput } from '../utils/chatOrderFixtures';

const READY = () => 'ready' as const;

// The adapter that maps one guarded-host opening (one OrderVisit) to the session's actor port, over fakes.
function buildOpening() {
  const { client, fetchMock } = buildClient();
  let n = 0;
  const holder: { actor: ChatOrderActor | null; openId: string } = { actor: null, openId: '' };
  const refresh = { current: async (): Promise<ChatOrderActor | null> => holder.actor };
  // The adapter is bound to the opening the session mints, so it is created lazily on first nextOpenId.
  let source!: ReturnType<typeof createOpeningActorSource>;
  const feedFor = (openId: string) => {
    holder.openId = openId;
    source = createOpeningActorSource({
      openId,
      readActor: () => holder.actor,
      refreshActor: () => refresh.current(),
    });
    return openId;
  };
  const session = createChatLinkedOrderSession(
    {
      actors: {
        current: (id) => source.current(id),
        epoch: () => source.epoch(),
        refresh: (request) => source.refresh(request),
        subscribe: (listener) => source.subscribe(listener),
      },
      readConversation: async ({ conversationId }) => buildDetail({ id: conversationId }),
      nextOpenId: () => feedFor(`TEST-ONLY-open-${++n}`),
      recovery: { check: async () => 'clear' },
    },
    true
  );
  async function launchReady() {
    const launched = session.launch(press('launch'), buildDetail().id);
    if (!launched.ok) throw new Error(launched.reason);
    holder.actor = buildActor(client, { openId: launched.openId });
    source.noteScope([client, 'session', 'workspace']);
    source.notifyProof();
    await flush();
    return launched;
  }
  return {
    client,
    fetchMock,
    session,
    holder,
    refresh,
    launchReady,
    getSource: () => source,
    parts: (clientPart: unknown) => [clientPart, 'session', 'workspace'],
  };
}

describe('opening actor source over the real session', () => {
  it('proves for its own opening only and reaches ready after a proof notice', async () => {
    const o = await buildOpening();
    const launched = await o.launchReady();
    expect(phaseOf(o.session.getView())).toBe('ready');
    expect(o.getSource().current(launched.openId)).toBe(o.holder.actor);
    expect(o.getSource().current('TEST-ONLY-other')).toBeNull();
    expect(o.fetchMock).not.toHaveBeenCalled();
  });

  it('retires the launch on a same-fingerprint client change, even A to B to A', async () => {
    const o = buildOpening();
    await o.launchReady();
    const other = buildClient().client;
    o.getSource().noteScope(o.parts(other));
    expect(phaseOf(o.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
    o.getSource().noteScope(o.parts(o.client));
    expect(o.getSource().epoch()).toBe(2);
    expect(phaseOf(o.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
  });

  it('counts an unchanged scope report as no change', async () => {
    const o = buildOpening();
    await o.launchReady();
    o.getSource().noteScope(o.parts(o.client));
    expect(o.getSource().epoch()).toBe(0);
    expect(phaseOf(o.session.getView())).toBe('ready');
  });

  it('declares no own change for a clean refresh and the attach succeeds once', async () => {
    const o = buildOpening();
    const { binding } = await o.launchReady();
    const input = buildManualInput();
    expect(o.session.reviewDraft(binding, press('review'), input, READY).ok).toBe(true);
    const result = await o.session.attachForSubmit(binding, press('create'), input, READY);
    expect(result.ok).toBe(true);
    expect(o.getSource().epoch()).toBe(0);
    expect(o.fetchMock).not.toHaveBeenCalled();
  });

  it('fails a held refresh when the scope changes while it is outstanding', async () => {
    const o = buildOpening();
    const { binding } = await o.launchReady();
    const held = buildDeferred<ChatOrderActor | null>();
    o.refresh.current = () => held.promise;
    const input = buildManualInput();
    o.session.reviewDraft(binding, press('review'), input, READY);
    const pending = o.session.attachForSubmit(binding, press('create'), input, READY);
    await flush();
    o.getSource().noteScope(o.parts(buildClient().client));
    held.resolve(o.holder.actor);
    expect(await pending).toEqual({ ok: false, reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE });
    expect(o.fetchMock).not.toHaveBeenCalled();
  });

  it('returns no proof for a refused, aborted, mismatched or retired refresh', async () => {
    const o = buildOpening();
    const launched = await o.launchReady();
    const source = o.getSource();
    const signal = new AbortController().signal;
    o.refresh.current = async () => null;
    expect(await source.refresh({ openId: launched.openId, signal })).toBeNull();
    o.refresh.current = async () => ({ ...o.holder.actor!, openId: 'TEST-ONLY-other' });
    expect(await source.refresh({ openId: launched.openId, signal })).toBeNull();
    const aborted = new AbortController();
    aborted.abort();
    o.refresh.current = async () => o.holder.actor;
    expect(await source.refresh({ openId: launched.openId, signal: aborted.signal })).toBeNull();
    expect(await source.refresh({ openId: 'TEST-ONLY-other', signal })).toBeNull();
    source.retire();
    expect(await source.refresh({ openId: launched.openId, signal })).toBeNull();
    expect(source.current(launched.openId)).toBeNull();
  });

  it('retire is one change, retires the launch and later notices do nothing', async () => {
    const o = buildOpening();
    await o.launchReady();
    o.getSource().retire();
    o.getSource().retire();
    o.getSource().noteScope(o.parts(buildClient().client));
    o.getSource().notifyProof();
    expect(o.getSource().epoch()).toBe(1);
    expect(phaseOf(o.session.getView())).toBe(`refused:${CHAT_HOST_REFUSALS.CAPABILITY_STALE}`);
  });

  it('keeps a second opening separate from a retired first one', async () => {
    const o = buildOpening();
    const first = await o.launchReady();
    const firstSource = o.getSource();
    firstSource.retire();
    const second = await o.launchReady();
    expect(second.openId).not.toBe(first.openId);
    expect(firstSource.current(second.openId)).toBeNull();
    expect(phaseOf(o.session.getView())).toBe('ready');
  });
});
