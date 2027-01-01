// The host composition must load with the transport, submission, draft screen and manual host unavailable:
// it only types against them, so it cannot create, send or mint a key by construction.
const FORBIDDEN_HOST_MODULES = [
  '@repo/api-client',
  '../../src/createOrderSubmission',
  '../../src/createOrderDraftScreen',
  '../../src/createOrderDraftComposition',
  '../../src/manualOrder',
  '../../src/createOrderSubmission/coordinator',
];

describe('chat-linked host composition boundary', () => {
  it('imports no transport, submission, draft or manual host module at runtime', () => {
    jest.isolateModules(() => {
      for (const id of FORBIDDEN_HOST_MODULES) {
        jest.doMock(id, () => {
          throw new Error(`forbidden runtime import: ${id}`);
        });
      }
      const host = jest.requireActual('../../src/chatLinkedOrderHost');
      expect(Object.keys(host).sort()).toEqual([
        'CHAT_HOST_REFUSALS',
        'CHAT_LINKED_ORDER_HOST_ENABLED',
        'USER_INTENT_ACTIONS',
        'createChatLinkedOrderSession',
        'createOpeningActorSource',
        'createUserIntent',
      ]);
      expect(host.CHAT_LINKED_ORDER_HOST_ENABLED).toBe(false);
    });
  });
});
