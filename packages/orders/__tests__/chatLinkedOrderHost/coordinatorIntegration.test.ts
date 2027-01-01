import { IDEMPOTENCY_KEY_HEADER } from '@repo/contracts';

import { CHAT_HOST_REFUSALS, createChatLinkedOrderSession } from '../../src/chatLinkedOrderHost';
import { createOrderSubmission } from '../../src/createOrderSubmission';
import type { SubmissionScope } from '../../src/createOrderSubmission/types';
import { buildHost, flush, launchReady, press } from '../utils/chatHostHarness';
import { buildManualInput, CONVERSATION_ID, CUSTOMER_ID } from '../utils/chatOrderFixtures';
import { USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

// The real submission coordinator over a mock transport, driven by the staged host session.
// This is the only place a request is ever made, and only through the existing coordinator.
function setupWithCoordinator() {
  const host = buildHost();
  const coordinator = createOrderSubmission();
  let keyCount = 0;
  const createKey = jest.fn(() => `TEST-ONLY-key-${++keyCount}`);
  let visit: ReturnType<typeof coordinator.open> | null = null;
  // Open the coordinator visit for the locked customer, as the guarded host does when a customer is chosen.
  function openVisit(openId: string) {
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
    visit = coordinator.open(host.client, scope, createKey);
    host.readSubmissionStatus.mockImplementation(() => visit?.getState().status ?? null);
    return visit;
  }
  return { host, coordinator, createKey, openVisit };
}

describe('staged host session over the real submission coordinator', () => {
  it('hands the reviewed linked input to exactly one create with one key, only when the seller submits', async () => {
    const { host, createKey, openVisit } = setupWithCoordinator();
    const { openId } = await launchReady(host);
    const visit = openVisit(openId);
    const input = buildManualInput();
    expect(host.session.reviewDraft(press('review'), input)).toEqual({ ok: true });
    const attached = await host.session.attachForSubmit(press('create'), input);
    if (!attached.ok) throw new Error('expected attach');
    // Review, attach and the fresh capability read send nothing and mint no key.
    expect(host.fetchMock).not.toHaveBeenCalled();
    expect(createKey).not.toHaveBeenCalled();

    host.fetchMock.mockRejectedValueOnce(new Error('connection dropped'));
    await visit.submit(attached.input);
    expect(visit.getState().status).toBe('uncertain');
    expect(host.fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = host.fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toMatchObject({
      customerId: CUSTOMER_ID,
      conversationId: CONVERSATION_ID,
    });
    expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe('TEST-ONLY-key-1');

    // A second linked input for this opening is refused, so no second key or request can follow.
    expect(await host.session.attachForSubmit(press('create'), input)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.ALREADY_ATTACHED,
    });
    expect(createKey).toHaveBeenCalledTimes(1);
    expect(host.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a new launch for the same customer while the earlier attempt is unresolved', async () => {
    const { host, coordinator, createKey, openVisit } = setupWithCoordinator();
    const first = await launchReady(host);
    const visit = openVisit(first.openId);
    const input = buildManualInput();
    host.session.reviewDraft(press('review'), input);
    const attached = await host.session.attachForSubmit(press('create'), input);
    if (!attached.ok) throw new Error('expected attach');
    host.fetchMock.mockRejectedValueOnce(new Error('connection dropped'));
    await visit.submit(attached.input);
    host.session.close();
    expect(visit.getState().status).toBe('uncertain');

    // A fresh launch gets a fresh opening, but the coordinator still holds the unresolved attempt.
    const second = host.session.launch(press('launch'), CONVERSATION_ID);
    if (!second.ok) throw new Error('expected launch');
    expect(second.openId).not.toBe(first.openId);
    host.prove(second.openId);
    await flush();
    const next = coordinator.open(
      host.client,
      {
        sessionId: 'session',
        userId: USER_ID,
        workspaceId: WORKSPACE_ID,
        customerId: CUSTOMER_ID,
        selectionId: '2',
        openId: second.openId,
        permissions: ['orders.create', 'orders.read', 'inbox.read', 'products.read'],
        writeAccess: true,
      },
      createKey
    );
    host.readSubmissionStatus.mockImplementation(() => next.getState().status);
    expect(next.getState().status).toBe('reconciliationRequired');
    expect(host.session.reviewDraft(press('review'), input)).toMatchObject({
      reason: CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY,
    });
    expect(host.fetchMock).toHaveBeenCalledTimes(1);
    expect(createKey).toHaveBeenCalledTimes(1);
  });

  it('is built from the same constructor, so a disabled default session cannot reach the coordinator', () => {
    const host = buildHost();
    const session = createChatLinkedOrderSession({
      actors: host.actors,
      readConversation: host.readConversation,
      nextOpenId: host.nextOpenId,
      recovery: host.recovery,
    });
    expect(session.launch(press('launch'), CONVERSATION_ID)).toMatchObject({ ok: false });
    expect(host.fetchMock).not.toHaveBeenCalled();
  });
});
