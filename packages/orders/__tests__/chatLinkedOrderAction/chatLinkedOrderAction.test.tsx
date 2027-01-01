import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useRef } from 'react';
import { Dimensions, Platform, Text } from 'react-native';

import {
  ChatLinkedOrderAction,
  createChatLinkedOrderAction,
  type ChatLinkedOrderHostSlot,
} from '../../src/chatLinkedOrderAction';
import { CHAT_HOST_REFUSALS, createUserIntent } from '../../src/chatLinkedOrderHost';
import { createOrderSubmission } from '../../src/createOrderSubmission';
import { buildHost, flush, type Host } from '../utils/chatHostHarness';
import {
  buildDetail,
  buildManualInput,
  CONVERSATION_ID,
  CUSTOMER_ID,
  OTHER_CONVERSATION_ID,
} from '../utils/chatOrderFixtures';
import { USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

// Synthetic web user flow: the real session, adapter, launcher and submission coordinator over a mock
// transport. The guarded manual host and the draft screen are stood in by `HostStandIn`, which drives the
// seam exactly as the staged draft patch does (review press, create press, synchronous dispatch check).
const WIDE = { width: 1280, height: 800, scale: 1, fontScale: 1 };
const COMPACT = { width: 390, height: 844, scale: 1, fontScale: 1 };
const windowBefore = Dimensions.get('window');

function setPlatform(os: string) {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
}
async function setWindow(size: typeof WIDE) {
  await act(async () => Dimensions.set({ window: size, screen: size }));
}

beforeEach(() => {
  setPlatform('web');
  Dimensions.set({ window: COMPACT, screen: COMPACT });
});
afterAll(() => {
  setPlatform('ios');
  Dimensions.set({ window: windowBefore, screen: windowBefore });
});

type Probe = {
  slots: ChatLinkedOrderHostSlot[];
  results: string[];
  coordinator: ReturnType<typeof createOrderSubmission>;
  createKey: jest.Mock;
  visit: ReturnType<ReturnType<typeof createOrderSubmission>['open']> | null;
  input: ReturnType<typeof buildManualInput>;
};

// Stands in for the guarded manual host and draft: proves the actor for its opening, opens the coordinator
// visit for the locked customer once the seam exists, and runs the review and create presses.
function buildStandIn(host: Host, probe: Probe) {
  return function HostStandIn({ slot }: { slot: ChatLinkedOrderHostSlot }) {
    probe.slots.push(slot);
    const proved = useRef<string | null>(null);
    useEffect(() => {
      if (proved.current === slot.openId) return;
      proved.current = slot.openId;
      host.prove(slot.openId);
    }, [slot.openId]);
    const { seam, openId } = slot;
    if (!seam) return null;
    if (!probe.visit) {
      probe.visit = probe.coordinator.open(
        host.client,
        {
          sessionId: 'session',
          userId: USER_ID,
          workspaceId: WORKSPACE_ID,
          customerId: seam.customerId,
          selectionId: '1',
          openId,
          permissions: ['orders.create', 'orders.read', 'inbox.read', 'products.read'],
          writeAccess: true,
        },
        probe.createKey
      );
    }
    const status = () => probe.visit?.getState().status ?? null;
    return (
      <>
        <Text testID="standin-draft">draft</Text>
        <Text
          testID="standin-confirm"
          onPress={() =>
            probe.results.push(String(seam.review(probe.input, createUserIntent('review'), status)))
          }
        >
          confirm
        </Text>
        <Text
          testID="standin-create"
          onPress={async () => {
            const linked = await seam.attach(probe.input, createUserIntent('create'), status);
            if (!linked) return void probe.results.push('attach-refused');
            if (!seam.confirmDispatch(linked, status))
              return void probe.results.push('dispatch-refused');
            await probe.visit!.submit(linked);
            probe.results.push('dispatched');
          }}
        >
          create
        </Text>
      </>
    );
  };
}

async function setup(
  options: Parameters<typeof buildHost>[0] = {},
  conversationId = CONVERSATION_ID
) {
  const host = buildHost(options);
  const adapter = createChatLinkedOrderAction(host.rawSession);
  let keys = 0;
  const probe: Probe = {
    slots: [],
    results: [],
    coordinator: createOrderSubmission(),
    createKey: jest.fn(() => `TEST-ONLY-key-${++keys}`),
    visit: null,
    input: buildManualInput(),
  };
  const HostStandIn = buildStandIn(host, probe);
  const renderHost = jest.fn((slot: ChatLinkedOrderHostSlot) => <HostStandIn slot={slot} />);
  const view = await render(
    <ChatLinkedOrderAction
      adapter={adapter}
      conversationId={conversationId}
      renderHost={renderHost}
      enabled
    />
  );
  return { host, adapter, probe, renderHost, view };
}

async function settle() {
  await act(async () => {
    await flush();
  });
}

async function launchToReady() {
  const ctx = await setup();
  await fireEvent.press(screen.getByTestId('chat-order-launch'));
  await settle();
  return ctx;
}

describe('chat-linked order action: web user flow', () => {
  it('renders nothing on native, even when enabled, and starts nothing', async () => {
    setPlatform('ios');
    const { host, renderHost } = await setup();
    expect(screen.queryByTestId('chat-order-launch')).toBeNull();
    expect(screen.toJSON()).toBeNull();
    expect(renderHost).not.toHaveBeenCalled();
    expect(host.nextOpenId).not.toHaveBeenCalled();
    setPlatform('android');
    await screen.unmount();
    await setup();
    expect(screen.toJSON()).toBeNull();
  });

  it('renders nothing on web while the hard-false gate is off (default)', async () => {
    const host = buildHost();
    const adapter = createChatLinkedOrderAction(host.rawSession);
    await render(
      <ChatLinkedOrderAction
        adapter={adapter}
        conversationId={CONVERSATION_ID}
        renderHost={() => null}
      />
    );
    expect(screen.toJSON()).toBeNull();
    expect(host.nextOpenId).not.toHaveBeenCalled();
  });

  it('shows only a named launch control first, and reads and sends nothing before it is pressed', async () => {
    const { host, renderHost } = await setup();
    expect(screen.getByLabelText('Create order from this chat')).toBeTruthy();
    expect(renderHost).not.toHaveBeenCalled();
    expect(host.nextOpenId).not.toHaveBeenCalled();
    expect(host.readConversation).not.toHaveBeenCalled();
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('runs launch, proof, review, create once: one linked request, one key, no auto send', async () => {
    const { host, probe } = await launchToReady();
    expect(screen.getByTestId('chat-order-linked-customer')).toHaveTextContent(
      /TEST-ONLY Customer/
    );
    expect(screen.getByTestId('standin-draft')).toBeTruthy();
    // Ready alone sends nothing, mints no key and creates no order.
    expect(host.fetchMock).not.toHaveBeenCalled();
    expect(probe.createKey).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('standin-confirm'));
    host.fetchMock.mockRejectedValueOnce(new Error('connection dropped'));
    await fireEvent.press(screen.getByTestId('standin-create'));
    await settle();
    expect(probe.results).toEqual(['true', 'dispatched']);
    expect(host.fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(host.fetchMock.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({ customerId: CUSTOMER_ID, conversationId: CONVERSATION_ID });
    expect(probe.createKey).toHaveBeenCalledTimes(1);

    // A second create press cannot send again for this opening.
    await fireEvent.press(screen.getByTestId('standin-create'));
    await settle();
    expect(probe.results.at(-1)).toBe('attach-refused');
    expect(host.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('mounts the host with the opening id while access is still being proven, and shows the draft only with the seam', async () => {
    const host = buildHost();
    const adapter = createChatLinkedOrderAction(host.rawSession);
    const slots: ChatLinkedOrderHostSlot[] = [];
    await render(
      <ChatLinkedOrderAction
        adapter={adapter}
        conversationId={CONVERSATION_ID}
        enabled
        renderHost={(slot) => {
          slots.push(slot);
          return null;
        }}
      />
    );
    await fireEvent.press(screen.getByTestId('chat-order-launch'));
    expect(screen.getByTestId('chat-order-checking')).toBeTruthy();
    expect(screen.queryByTestId('chat-order-linked-customer')).toBeNull();
    expect(slots.at(-1)).toMatchObject({ seam: null });
    expect(slots.at(-1)!.openId).toBeTruthy();
    expect(host.readConversation).not.toHaveBeenCalled();
    await act(async () => host.prove(slots.at(-1)!.openId));
    await settle();
    expect(slots.at(-1)!.seam).not.toBeNull();
  });

  it('lays out beside the conversation when wide and over it when compact, without closing the launch', async () => {
    const { probe } = await launchToReady();
    expect(screen.getByTestId('chat-order-panel-compact')).toBeTruthy();
    const opening = probe.slots.at(-1)!.openId;
    await setWindow(WIDE);
    expect(screen.getByTestId('chat-order-panel-wide')).toBeTruthy();
    expect(screen.queryByTestId('chat-order-panel-compact')).toBeNull();
    expect(probe.slots.at(-1)!.openId).toBe(opening);
    expect(screen.getByTestId('standin-draft')).toBeTruthy();
    await setWindow(COMPACT);
    expect(screen.getByTestId('chat-order-panel-compact')).toBeTruthy();
  });

  it('keeps the same seam object while layout or review changes, so the draft is not retired', async () => {
    const { probe } = await launchToReady();
    const before = probe.slots.at(-1)!.seam;
    await fireEvent.press(screen.getByTestId('standin-confirm'));
    await setWindow(WIDE);
    expect(probe.slots.at(-1)!.seam).toBe(before);
  });

  it('explains an unlinked conversation without a guest or new customer, and Dismiss returns to Launch', async () => {
    const host = buildHost();
    host.readConversation.mockResolvedValue(buildDetail({ customer: null }));
    const adapter = createChatLinkedOrderAction(host.rawSession);
    // A stable component: the guarded host proves the actor once per opening, never on every render.
    const Prove = ({ openId }: { openId: string }) => {
      useEffect(() => host.prove(openId), [openId]);
      return null;
    };
    const renderHost = jest.fn((slot: ChatLinkedOrderHostSlot) => <Prove openId={slot.openId} />);
    await render(
      <ChatLinkedOrderAction
        adapter={adapter}
        conversationId={CONVERSATION_ID}
        enabled
        renderHost={renderHost}
      />
    );
    await fireEvent.press(screen.getByTestId('chat-order-launch'));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent(/not linked to a saved customer/);
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.queryByTestId('chat-order-panel-compact')).toBeNull();
    await fireEvent.press(screen.getByText('Dismiss'));
    expect(screen.getByTestId('chat-order-launch')).toBeTruthy();
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('says order creation is paused when no durable recovery store exists, and offers no retry', async () => {
    const { host } = await setup({ withRecovery: false });
    await fireEvent.press(screen.getByTestId('chat-order-launch'));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /paused until earlier order attempts can be verified/
    );
    expect(screen.queryByText('Try again')).toBeNull();
    expect(host.nextOpenId).not.toHaveBeenCalled();
  });

  it('refuses while the host gate is off even though the action is shown', async () => {
    const { host } = await setup({ enabled: false });
    await fireEvent.press(screen.getByTestId('chat-order-launch'));
    expect(screen.getByRole('alert')).toHaveTextContent(/not available yet/);
    expect(host.readConversation).not.toHaveBeenCalled();
  });

  it('offers Try again after a failed read and starts a fresh opening', async () => {
    const { host, probe } = await setup();
    host.readConversation.mockRejectedValueOnce(new Error('offline'));
    await fireEvent.press(screen.getByTestId('chat-order-launch'));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be loaded/);
    const firstOpening = probe.slots.at(0)!.openId;
    await fireEvent.press(screen.getByText('Try again'));
    await settle();
    expect(screen.getByTestId('chat-order-linked-customer')).toBeTruthy();
    expect(probe.slots.at(-1)!.openId).not.toBe(firstOpening);
    expect(host.nextOpenId).toHaveBeenCalledTimes(2);
  });

  it('closing the panel retires the launch: a retained seam cannot review, attach or dispatch', async () => {
    const { host, probe } = await launchToReady();
    const retained = probe.slots.at(-1)!.seam!;
    await fireEvent.press(screen.getByTestId('chat-order-close'));
    expect(screen.getByTestId('chat-order-launch')).toBeTruthy();
    expect(screen.queryByTestId('standin-draft')).toBeNull();
    const status = () => 'ready' as const;
    expect(retained.review(probe.input, createUserIntent('review'), status)).toBe(false);
    expect(await retained.attach(probe.input, createUserIntent('create'), status)).toBeNull();
    expect(retained.confirmDispatch(probe.input, status)).toBe(false);
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('leaving the conversation retires its launch and a new conversation starts from Launch', async () => {
    const { host, probe, adapter, renderHost, view } = await launchToReady();
    const retained = probe.slots.at(-1)!.seam!;
    await view.rerender(
      <ChatLinkedOrderAction
        adapter={adapter}
        conversationId={OTHER_CONVERSATION_ID}
        enabled
        renderHost={renderHost}
      />
    );
    expect(screen.getByTestId('chat-order-launch')).toBeTruthy();
    expect(retained.review(probe.input, createUserIntent('review'), () => 'ready')).toBe(false);
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('unmounting retires the launch', async () => {
    const { probe, view, adapter } = await launchToReady();
    const retained = probe.slots.at(-1)!.seam!;
    await view.unmount();
    expect(adapter.getState().view).toEqual({ phase: 'closed' });
    expect(retained.confirmDispatch(probe.input, () => 'ready')).toBe(false);
  });

  it('closes the draft and sends nothing when access changes after review but before dispatch', async () => {
    const { host, probe } = await launchToReady();
    await fireEvent.press(screen.getByTestId('standin-confirm'));
    // A silent same-fingerprint change (session or client swapped and swapped back) moves the counter only.
    host.change({}, true);
    await fireEvent.press(screen.getByTestId('standin-create'));
    await settle();
    expect(probe.results).toEqual(['true', 'attach-refused']);
    expect(host.fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/access or workspace changed/);
    expect(screen.queryByTestId('standin-draft')).toBeNull();
  });

  it('refuses a review for an edited body: only the exact confirmed input can be created', async () => {
    const { host, probe } = await launchToReady();
    await fireEvent.press(screen.getByTestId('standin-confirm'));
    probe.input = buildManualInput({
      lines: [{ ...probe.input.lines[0]!, quantity: probe.input.lines[0]!.quantity + 1 }],
    });
    await fireEvent.press(screen.getByTestId('standin-create'));
    await settle();
    expect(probe.results).toEqual(['true', 'attach-refused']);
    expect(host.fetchMock).not.toHaveBeenCalled();
  });

  it('names the same reason code a host refusal carries and never shows customer data in a refusal', async () => {
    const { host } = await setup();
    host.readConversation.mockRejectedValueOnce(new Error('TEST-ONLY secret detail'));
    await fireEvent.press(screen.getByTestId('chat-order-launch'));
    await settle();
    expect(screen.queryByText(/TEST-ONLY secret detail/)).toBeNull();
    expect(CHAT_HOST_REFUSALS.READ_FAILED).toBe('read_failed');
  });
});
