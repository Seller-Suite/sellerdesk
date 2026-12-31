// The adapter must load with the transport, submission path and manual host unavailable.
const FORBIDDEN_MODULES = [
  '@repo/api-client',
  '../../src/createOrderSubmission',
  '../../src/createOrderDraftScreen',
  '../../src/createOrderDraftComposition',
  '../../src/manualOrder',
];

describe('chat-linked order adapter boundary', () => {
  it('imports no transport, submission, draft or manual host module at runtime', () => {
    jest.isolateModules(() => {
      for (const id of FORBIDDEN_MODULES) {
        jest.doMock(id, () => {
          throw new Error(`forbidden runtime import: ${id}`);
        });
      }
      const adapter = jest.requireActual('../../src/chatLinkedOrder');
      expect(Object.keys(adapter).sort()).toEqual([
        'CHAT_ORDER_REFUSALS',
        'attachConversationLink',
        'confirmSellerReview',
        'createChatOrderLauncher',
      ]);
    });
  });
});
