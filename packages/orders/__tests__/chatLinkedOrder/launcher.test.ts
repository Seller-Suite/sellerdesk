import {
  attachConversationLink,
  CHAT_ORDER_REFUSALS,
  confirmSellerReview,
  createChatOrderLauncher,
  type ChatOrderActor,
  type ChatOrderLaunch,
  type SellerReview,
} from '../../src/chatLinkedOrder';
import {
  buildActor,
  buildClient,
  buildDetail,
  buildLoad,
  buildManualInput,
  CONVERSATION_ID,
  CUSTOMER_ID,
  OTHER_CONVERSATION_ID,
  OTHER_CUSTOMER_ID,
} from '../utils/chatOrderFixtures';
import { buildPublicOrder, SECOND_LINE_ID, SECOND_WORKSPACE_ID } from '../utils/orderFixtures';

// Open a launch for a ready synthetic actor, optionally replacing parts of the load.
function setup(overrides: Partial<ChatOrderActor> = {}) {
  const { client, fetchMock } = buildClient();
  const actor = buildActor(client, overrides);
  const launcher = createChatOrderLauncher();
  return { actor, client, fetchMock, launcher };
}

// Open and require success so later steps can use the launch.
function openOk(launcher: ReturnType<typeof createChatOrderLauncher>, actor: ChatOrderActor) {
  const result = launcher.open(actor, buildLoad(actor));
  if (!result.ok) throw new Error(`expected launch, got ${result.reason}`);
  return result.launch;
}

// Mint a review for a launch and require success.
function reviewOk(
  launch: ChatOrderLaunch,
  actor: ChatOrderActor,
  input = buildManualInput()
): SellerReview {
  const result = confirmSellerReview(launch, actor, input);
  if (!result.ok) throw new Error(`expected review, got ${result.reason}`);
  return result.review;
}

describe('opening a chat-linked launch', () => {
  it('prefills the real linked customer and requires seller review without creating or sending', () => {
    const { actor, launcher, fetchMock } = setup();
    const launch = openOk(launcher, actor);
    expect(launch).toMatchObject({
      conversationId: CONVERSATION_ID,
      prefill: { customerId: CUSTOMER_ID, customerDisplayName: 'TEST-ONLY Customer' },
      requiresSellerReview: true,
      autoCreate: false,
      autoSend: false,
    });
    expect(launch.isCurrent(actor)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a frozen snapshot detached from the source detail', () => {
    const { actor, launcher } = setup();
    const detail = buildDetail();
    const result = launcher.open(actor, buildLoad(actor, { detail }));
    if (!result.ok) throw new Error('expected launch');
    detail.customer = { id: OTHER_CUSTOMER_ID, displayName: 'TEST-ONLY Changed' };
    expect(result.launch.prefill.customerId).toBe(CUSTOMER_ID);
    expect(Object.isFrozen(result.launch)).toBe(true);
    expect(Object.isFrozen(result.launch.prefill)).toBe(true);
    // Writes to a frozen object are ignored (or throw in strict mode); the value must not change.
    try {
      (result.launch.prefill as { customerId: string }).customerId = OTHER_CUSTOMER_ID;
    } catch {
      // Strict-mode runtimes throw; either way the snapshot is unchanged.
    }
    expect(result.launch.prefill.customerId).toBe(CUSTOMER_ID);
  });

  it('normalizes upper-case ids so comparisons stay exact', () => {
    const { actor, launcher } = setup();
    const result = launcher.open(
      actor,
      buildLoad(actor, {
        requestedConversationId: CONVERSATION_ID.toUpperCase(),
        detail: buildDetail({
          customer: { id: CUSTOMER_ID.toUpperCase(), displayName: 'TEST-ONLY Customer' },
        }),
      })
    );
    expect(result).toMatchObject({
      ok: true,
      launch: { conversationId: CONVERSATION_ID, prefill: { customerId: CUSTOMER_ID } },
    });
  });

  it.each([
    ['no actor', null, CHAT_ORDER_REFUSALS.ACTOR_NOT_READY],
    ['blank session', { sessionId: ' ' }, CHAT_ORDER_REFUSALS.ACTOR_NOT_READY],
    ['blank open id', { openId: '' }, CHAT_ORDER_REFUSALS.ACTOR_NOT_READY],
    ['bad workspace id', { workspaceId: 'not-a-uuid' }, CHAT_ORDER_REFUSALS.ACTOR_NOT_READY],
    ['bad member id', { memberId: 'x' }, CHAT_ORDER_REFUSALS.ACTOR_NOT_READY],
    [
      'missing inbox.read',
      { permissions: ['orders.create', 'orders.read', 'products.read'] as const },
      CHAT_ORDER_REFUSALS.PERMISSION_MISSING,
    ],
    [
      'missing orders.create',
      { permissions: ['orders.read', 'inbox.read', 'products.read'] as const },
      CHAT_ORDER_REFUSALS.PERMISSION_MISSING,
    ],
    ['writes unavailable', { canCreateOrder: false }, CHAT_ORDER_REFUSALS.WRITE_UNAVAILABLE],
    ['no currency', { currency: null }, CHAT_ORDER_REFUSALS.CURRENCY_UNAVAILABLE],
    ['unsupported currency', { currency: 'XXX' }, CHAT_ORDER_REFUSALS.CURRENCY_UNAVAILABLE],
  ])('refuses when the actor is not ready: %s', (_name, overrides, reason) => {
    const { actor, launcher, fetchMock } = setup(overrides ?? {});
    const load = buildLoad(actor);
    expect(launcher.open(overrides === null ? null : actor, load)).toEqual({ ok: false, reason });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a detail stamped for another workspace', () => {
    const { actor, launcher } = setup();
    const result = launcher.open(actor, buildLoad(actor, { workspaceId: SECOND_WORKSPACE_ID }));
    expect(result).toEqual({ ok: false, reason: CHAT_ORDER_REFUSALS.LOAD_SCOPE_MISMATCH });
  });

  it('refuses a detail loaded for another user, session, opening or client', () => {
    const { actor, launcher } = setup();
    const other = buildClient().client;
    for (const stamp of [
      { userId: 'other-user' },
      { sessionId: 'other-session' },
      { openId: 'other-open' },
      { client: other },
    ]) {
      expect(launcher.open(actor, buildLoad(actor, stamp))).toEqual({
        ok: false,
        reason: CHAT_ORDER_REFUSALS.LOAD_SCOPE_MISMATCH,
      });
    }
  });

  it('refuses an aborted load', () => {
    const { actor, launcher } = setup();
    const controller = new AbortController();
    controller.abort();
    expect(launcher.open(actor, buildLoad(actor, { signal: controller.signal }))).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.LOAD_ABORTED,
    });
  });

  it('refuses a malformed detail without echoing it', () => {
    const { actor, launcher } = setup();
    for (const detail of [null, {}, 'x', buildDetail({ customer: { id: 'nope' } })]) {
      expect(launcher.open(actor, buildLoad(actor, { detail }))).toEqual({
        ok: false,
        reason: CHAT_ORDER_REFUSALS.DETAIL_INVALID,
      });
    }
  });

  it('refuses a detail for a different conversation than requested', () => {
    const { actor, launcher } = setup();
    expect(
      launcher.open(actor, buildLoad(actor, { requestedConversationId: OTHER_CONVERSATION_ID }))
    ).toEqual({ ok: false, reason: CHAT_ORDER_REFUSALS.CONVERSATION_MISMATCH });
    expect(
      launcher.open(actor, buildLoad(actor, { requestedConversationId: 'not-a-uuid' }))
    ).toEqual({ ok: false, reason: CHAT_ORDER_REFUSALS.CONVERSATION_MISMATCH });
  });

  it('never invents a customer when none is linked or the customer was erased', () => {
    const { actor, launcher } = setup();
    // The server nulls the customer for an unlinked contact and for an erased customer alike.
    const detail = buildDetail({
      customer: null,
      contact: {
        id: buildDetail().contact.id,
        displayName: 'TEST-ONLY Name',
        handle: '@test',
        phone: '+910000000000',
      },
    });
    expect(launcher.open(actor, buildLoad(actor, { detail }))).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.CUSTOMER_NOT_LINKED,
    });
  });

  it('refuses a placeholder customer id', () => {
    const { actor, launcher } = setup();
    const detail = buildDetail({
      customer: { id: '00000000-0000-0000-0000-000000000000', displayName: 'TEST-ONLY' },
    });
    expect(launcher.open(actor, buildLoad(actor, { detail }))).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.CUSTOMER_INVALID,
    });
  });
});

describe('stale launch', () => {
  it.each([
    ['another session', { sessionId: 'next-session' }],
    ['another user', { userId: 'next-user' }],
    ['another workspace', { workspaceId: SECOND_WORKSPACE_ID }],
    ['another opening', { openId: 'next-open' }],
    [
      'a revoked permission',
      { permissions: ['orders.create', 'orders.read', 'products.read'] as const },
    ],
    ['a lost write capability', { canCreateOrder: false }],
    ['a changed currency', { currency: 'USD' as 'INR' }],
  ])('stops being current after %s', (_name, change) => {
    const { actor, launcher } = setup();
    const launch = openOk(launcher, actor);
    expect(launch.isCurrent({ ...actor, ...change })).toBe(false);
    expect(launch.isCurrent(null)).toBe(false);
  });

  it('stops being current when the client is replaced', () => {
    const { actor, launcher } = setup();
    const launch = openOk(launcher, actor);
    expect(launch.isCurrent({ ...actor, client: buildClient().client })).toBe(false);
  });

  it('retires the earlier launch when another opens or the launcher closes', () => {
    const { actor, launcher } = setup();
    const first = openOk(launcher, actor);
    const second = openOk(launcher, actor);
    expect(first.isCurrent(actor)).toBe(false);
    expect(second.isCurrent(actor)).toBe(true);
    launcher.close();
    expect(second.isCurrent(actor)).toBe(false);
  });

  it('stops being current once its load signal aborts', () => {
    const { actor, launcher } = setup();
    const controller = new AbortController();
    const result = launcher.open(actor, buildLoad(actor, { signal: controller.signal }));
    if (!result.ok) throw new Error('expected launch');
    controller.abort();
    expect(result.launch.isCurrent(actor)).toBe(false);
  });

  it('refuses a stale callback that tries to attach the link', () => {
    const { actor, launcher, fetchMock } = setup();
    const stale = openOk(launcher, actor);
    const review = reviewOk(stale, actor);
    openOk(launcher, actor);
    expect(attachConversationLink(stale, actor, buildManualInput(), review)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.STALE_LAUNCH,
    });
    expect(confirmSellerReview(stale, actor, buildManualInput())).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.STALE_LAUNCH,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('staged link attachment', () => {
  // Open a launch and return it with its actor and launcher.
  function ready() {
    const { actor, launcher, fetchMock } = setup();
    return { actor, launcher, launch: openOk(launcher, actor), fetchMock };
  }

  // Open a launch for a second real customer and conversation under the same actor.
  function openSecondCustomer(
    launcher: ReturnType<typeof createChatOrderLauncher>,
    actor: ChatOrderActor
  ) {
    const result = launcher.open(
      actor,
      buildLoad(actor, {
        requestedConversationId: OTHER_CONVERSATION_ID,
        detail: buildDetail({
          id: OTHER_CONVERSATION_ID,
          customer: { id: OTHER_CUSTOMER_ID, displayName: 'TEST-ONLY Second' },
        }),
      })
    );
    if (!result.ok) throw new Error('expected launch');
    return result.launch;
  }

  it('adds only the verified conversation id to the exact reviewed input', () => {
    const { actor, launch, fetchMock } = ready();
    const input = buildManualInput();
    const result = attachConversationLink(launch, actor, input, reviewOk(launch, actor, input));
    expect(result).toEqual({ ok: true, input: { ...input, conversationId: CONVERSATION_ID } });
    expect(input).not.toHaveProperty('conversationId');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts the identical payload again and upper-case ids that normalize to it', () => {
    const { actor, launch } = ready();
    const review = reviewOk(launch, actor);
    expect(attachConversationLink(launch, actor, buildManualInput(), review).ok).toBe(true);
    expect(
      attachConversationLink(
        launch,
        actor,
        buildManualInput({ customerId: CUSTOMER_ID.toUpperCase() }),
        review
      ).ok
    ).toBe(true);
  });

  it('keeps the review opaque, with no field or personal data', () => {
    const { actor, launch } = ready();
    const review = reviewOk(launch, actor);
    expect(Object.isFrozen(review)).toBe(true);
    expect(Object.keys(review)).toEqual([]);
    expect(JSON.stringify(review)).toBe('{}');
  });

  it.each([
    ['no review', null],
    ['a forged empty object', {} as SellerReview],
    ['the old flag-and-user shape', { confirmed: true, userId: 'user' } as unknown as SellerReview],
  ])('requires a minted review: %s', (_name, review) => {
    const { actor, launch } = ready();
    expect(attachConversationLink(launch, actor, buildManualInput(), review)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.REVIEW_REQUIRED,
    });
  });

  it('refuses a review from an older launch or opening for the same seller', () => {
    const { actor, launcher, launch } = ready();
    const oldReview = reviewOk(launch, actor);
    const nextActor = { ...actor, openId: 'open-2' };
    const nextLaunch = openOk(launcher, nextActor);
    expect(attachConversationLink(nextLaunch, nextActor, buildManualInput(), oldReview)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.REVIEW_MISMATCH,
    });
    // Re-opening in the same opening yields a fresh launch that needs its own review.
    const nextReview = reviewOk(nextLaunch, nextActor);
    const sameOpening = openOk(launcher, nextActor);
    expect(attachConversationLink(sameOpening, nextActor, buildManualInput(), nextReview)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.REVIEW_MISMATCH,
    });
    expect(
      attachConversationLink(
        sameOpening,
        nextActor,
        buildManualInput(),
        reviewOk(sameOpening, nextActor)
      ).ok
    ).toBe(true);
  });

  it('refuses a review from one linked customer for another launch', () => {
    const { actor, launcher, launch } = ready();
    const firstReview = reviewOk(launch, actor);
    const second = openSecondCustomer(launcher, actor);
    const secondInput = buildManualInput({ customerId: OTHER_CUSTOMER_ID });
    expect(attachConversationLink(second, actor, secondInput, firstReview)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.REVIEW_MISMATCH,
    });
    expect(
      attachConversationLink(second, actor, secondInput, reviewOk(second, actor, secondInput)).ok
    ).toBe(true);
    // The first launch was superseded, so its own review no longer attaches either.
    expect(attachConversationLink(launch, actor, buildManualInput(), firstReview)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.STALE_LAUNCH,
    });
  });

  it('refuses a review minted under another seller or actor', () => {
    const { actor, launch } = ready();
    const review = reviewOk(launch, actor);
    const otherSeller = { ...actor, userId: 'other-user' };
    expect(attachConversationLink(launch, otherSeller, buildManualInput(), review)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.STALE_LAUNCH,
    });
  });

  const order = buildPublicOrder();
  it.each([
    ['line variant', { lines: [{ variantId: SECOND_LINE_ID, quantity: 2, discountMinor: 0 }] }],
    [
      'line quantity',
      { lines: [{ variantId: order.items[0]!.variantId, quantity: 3, discountMinor: 0 }] },
    ],
    [
      'line discount',
      { lines: [{ variantId: order.items[0]!.variantId, quantity: 2, discountMinor: 100 }] },
    ],
    [
      'line price override',
      {
        lines: [
          {
            variantId: order.items[0]!.variantId,
            quantity: 2,
            discountMinor: 0,
            unitPriceMinor: 1,
          },
        ],
      },
    ],
    [
      'an added line',
      {
        lines: [
          { variantId: order.items[0]!.variantId, quantity: 2, discountMinor: 0 },
          { variantId: order.items[0]!.variantId, quantity: 1, discountMinor: 0 },
        ],
      },
    ],
    ['fulfilment method', { fulfilmentMethod: 'pickup' as const, shippingAddress: undefined }],
    ['shipping charge', { shippingMinor: 7000 }],
    ['address', { shippingAddress: { ...order.shippingAddress!, city: 'TEST-ONLY Elsewhere' } }],
    ['notes', { notes: 'TEST-ONLY changed after review' }],
  ])('refuses a payload whose %s changed after review', (_name, change) => {
    const { actor, launch } = ready();
    const review = reviewOk(launch, actor);
    const changed = { ...buildManualInput(), ...change };
    expect(attachConversationLink(launch, actor, changed, review)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.REVIEW_MISMATCH,
    });
    // A new review of the changed payload is the only way forward.
    expect(
      attachConversationLink(launch, actor, changed, reviewOk(launch, actor, changed)).ok
    ).toBe(true);
  });

  it('refuses a reviewed payload that already names another conversation', () => {
    const { actor, launch } = ready();
    const review = reviewOk(launch, actor);
    expect(
      attachConversationLink(
        launch,
        actor,
        buildManualInput({ conversationId: OTHER_CONVERSATION_ID }),
        review
      )
    ).toEqual({ ok: false, reason: CHAT_ORDER_REFUSALS.CONVERSATION_MISMATCH });
  });

  it('keeps the linked customer immutable: another customer is refused at review and attach', () => {
    const { actor, launch } = ready();
    const review = reviewOk(launch, actor);
    const other = buildManualInput({ customerId: OTHER_CUSTOMER_ID });
    expect(confirmSellerReview(launch, actor, other)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.CUSTOMER_MISMATCH,
    });
    expect(attachConversationLink(launch, actor, other, review)).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.CUSTOMER_MISMATCH,
    });
  });

  it('matches the server currency contract: a stated currency must equal the workspace currency', () => {
    const { actor, launch } = ready();
    expect(confirmSellerReview(launch, actor, buildManualInput({ currency: 'INR' })).ok).toBe(true);
    expect(confirmSellerReview(launch, actor, buildManualInput()).ok).toBe(true);
    expect(
      confirmSellerReview(launch, actor, buildManualInput({ currency: 'USD' as 'INR' }))
    ).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.CURRENCY_MISMATCH,
    });
    const review = reviewOk(launch, actor);
    expect(
      attachConversationLink(launch, actor, buildManualInput({ currency: 'USD' as 'INR' }), review)
    ).toEqual({ ok: false, reason: CHAT_ORDER_REFUSALS.CURRENCY_MISMATCH });
  });

  it('refuses an input the order schema rejects without echoing it', () => {
    const { actor, launch } = ready();
    expect(confirmSellerReview(launch, actor, buildManualInput({ lines: [] }))).toEqual({
      ok: false,
      reason: CHAT_ORDER_REFUSALS.INPUT_INVALID,
    });
  });

  it('refuses after the actor loses its grant', () => {
    const { actor, launch } = ready();
    const review = reviewOk(launch, actor);
    const revoked = {
      ...actor,
      permissions: ['orders.create', 'orders.read', 'products.read'] as const,
    };
    for (const current of [revoked, null]) {
      expect(attachConversationLink(launch, current, buildManualInput(), review)).toEqual({
        ok: false,
        reason: CHAT_ORDER_REFUSALS.STALE_LAUNCH,
      });
    }
  });
});
