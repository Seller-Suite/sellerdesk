import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';
import { InboxError } from '../../../src/modules/inbox/errors';
import { createInboxRoutes } from '../../../src/modules/inbox/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';

const sendMock = jest.fn();
const retryMock = jest.fn();

const workspaceId = randomUUID();
const conversationId = randomUUID();
const memberId = randomUUID();
const messageId = randomUUID();
const clientMessageId = randomUUID();
const thread = `/api/workspaces/${workspaceId}/inbox/conversations/${conversationId}`;
const { db } = createFakeDatabase([]);
const app = new Hono().route(
  '/',
  createInboxRoutes({
    db,
    outbound: { providerSends: true, sendMessage: sendMock, retryMessage: retryMock },
    getSessionUser: async () => ({ id: 'user', name: 'Seller', role: 'user' }),
    findMembership: async (id) =>
      id === workspaceId ? { memberId, role: WorkspaceRole.AGENT } : null,
  })
);
const message = {
  id: messageId,
  conversationId,
  deliveryStatus: 'pending',
  partialDelivery: false,
  sendAbandoned: false,
  isPrivate: false,
  providerMessageId: 'wamid.secret',
  requestHash: 'hash',
};
const post = (path: string, body: unknown) =>
  app.request(thread + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

beforeEach(() => {
  jest.resetAllMocks();
});

describe('POST messages', () => {
  it('accepts text with 202, a note with 201 and a replay with 200, hiding provider data', async () => {
    sendMock.mockResolvedValueOnce({ message, replayed: false, retryEligible: false } as never);
    const accepted = await post('/messages', { clientMessageId, text: 'Hello' });
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({
      id: messageId,
      conversationId,
      deliveryStatus: 'pending',
      retryEligible: false,
      partialDelivery: false,
      sendAbandoned: false,
    });
    expect(sendMock).toHaveBeenCalledWith(workspaceId, db, {
      conversationId,
      memberId,
      clientMessageId,
      kind: 'text',
      content: 'Hello',
      isPrivate: false,
    });
    sendMock.mockResolvedValueOnce({
      message: { ...message, isPrivate: true },
      replayed: false,
      retryEligible: false,
    } as never);
    expect(
      (await post('/messages', { clientMessageId, text: 'Note', isPrivate: true })).status
    ).toBe(201);
    sendMock.mockResolvedValueOnce({ message, replayed: true, retryEligible: true } as never);
    const replay = await post('/messages', { clientMessageId, text: 'Hello' });
    expect(replay.status).toBe(200);
    expect((await replay.json()).retryEligible).toBe(true);
  });

  it('maps a template body to the transactional input', async () => {
    sendMock.mockResolvedValueOnce({ message, replayed: false, retryEligible: false } as never);
    await post('/messages', { clientMessageId, template: { name: 'welcome', language: 'en' } });
    expect(sendMock.mock.calls[0]![2]).toEqual({
      conversationId,
      memberId,
      clientMessageId,
      kind: 'template',
      content: '',
      name: 'welcome',
      language: 'en',
      params: [],
      isPrivate: false,
    });
  });

  it.each([
    ['not json', '{'],
    ['unknown key', { clientMessageId, text: 'Hi', attachments: [] }],
    ['no content', { clientMessageId }],
    ['template marker', { clientMessageId, text: '{{x}}' }],
  ])('rejects %s before touching the database', async (_name, body) => {
    const response = await post('/messages', body);
    expect([400, 422]).toContain(response.status);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it.each([
    ['window_expired', 409, 'window_expired'],
    ['channel_disconnected', 409, 'channel_disconnected'],
    ['idempotency_conflict', 409, 'idempotency_conflict'],
    ['retry_not_allowed', 409, 'retry_not_allowed'],
    ['service_unavailable', 503, 'service_unavailable'],
    ['template_not_approved', 422, 'template_not_approved'],
    ['template_params_invalid', 422, 'template_params_invalid'],
    ['not_found', 404, 'conversation_not_found'],
  ])('maps %s to %i', async (failure, status, code) => {
    sendMock.mockRejectedValueOnce(new Error(failure));
    const response = await post('/messages', { clientMessageId, text: 'Hello' });
    expect(response.status).toBe(status);
    expect((await response.json()).error.code).toBe(code);
  });

  it('does not expose unexpected failures', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    sendMock.mockRejectedValueOnce(new Error('SYNTHETIC_secret'));
    const response = await post('/messages', { clientMessageId, text: 'Hello' });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('SYNTHETIC_secret');
    quiet.mockRestore();
  });

  it('reports the blocked recipient field', async () => {
    sendMock.mockRejectedValueOnce(new InboxError('validation_failed', { recipient: 'blocked' }));
    const response = await post('/messages', { clientMessageId, text: 'Hello' });
    expect(response.status).toBe(422);
    expect((await response.json()).error.fields).toEqual({ recipient: 'blocked' });
  });
});

describe('POST messages/:messageId/retry', () => {
  it('re-queues with 202 and passes resupplied content and the acknowledgement', async () => {
    retryMock.mockResolvedValue(message as never);
    expect((await post(`/messages/${messageId}/retry`, {})).status).toBe(202);
    expect(retryMock.mock.calls[0]![2]).toEqual({
      conversationId,
      messageId,
      memberId,
      acknowledgeDuplicate: false,
      content: undefined,
    });
    await post(`/messages/${messageId}/retry`, {
      content: { text: 'Hello' },
      acknowledgeDuplicate: true,
    });
    expect(retryMock.mock.calls[1]![2]).toMatchObject({
      acknowledgeDuplicate: true,
      content: { kind: 'text', content: 'Hello' },
    });
    await post(`/messages/${messageId}/retry`, {
      content: { template: { name: 'welcome', language: 'en', params: ['A'] } },
    });
    expect(retryMock.mock.calls[2]![2].content).toEqual({
      kind: 'template',
      name: 'welcome',
      language: 'en',
      params: ['A'],
    });
  });

  it('rejects malformed ids and bodies and surfaces missing messages', async () => {
    expect((await post('/messages/not-a-uuid/retry', {})).status).toBe(404);
    expect((await post(`/messages/${messageId}/retry`, { extra: true })).status).toBe(422);
    expect((await post(`/messages/${messageId}/retry`, '{')).status).toBe(400);
    retryMock.mockRejectedValueOnce(new Error('message_not_found'));
    const missing = await post(`/messages/${messageId}/retry`, {});
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe('message_not_found');
    retryMock.mockRejectedValueOnce(new Error('retry_not_allowed'));
    expect((await post(`/messages/${messageId}/retry`, {})).status).toBe(409);
    expect(retryMock).toHaveBeenCalledTimes(2);
  });

  it('hides other workspaces and never reaches the service', async () => {
    const other = await app.request(
      `/api/workspaces/${randomUUID()}/inbox/conversations/${conversationId}/messages`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientMessageId, text: 'Hi' }),
      }
    );
    expect(other.status).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });
});
