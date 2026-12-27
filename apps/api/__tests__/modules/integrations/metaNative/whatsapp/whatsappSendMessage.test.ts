import { graphClient } from '../../../../../src/modules/integrations/metaNative/metaGraphClient';
import {
  templateComponents,
  whatsappSendMessage,
  type WhatsappSendInput,
} from '../../../../../src/modules/integrations/metaNative/whatsapp/whatsappSendMessage';

const base = {
  workspaceId: 'w',
  channelId: 'c',
  phoneNumberId: '123',
  token: 'SYNTHETIC_token',
  to: '919999999999',
};
const text: WhatsappSendInput = { ...base, payload: { kind: 'text', content: 'Hello' } };

describe('WhatsApp send adapter', () => {
  it('posts a JSON text body and returns the provider message id', async () => {
    const graph = jest.fn().mockResolvedValue({ messages: [{ id: 'wamid.1' }] });
    const result = await whatsappSendMessage(graph)(text);
    expect(result).toEqual({ providerMessageId: 'wamid.1' });
    const call = graph.mock.calls[0]![0];
    expect(call).toMatchObject({
      method: 'POST',
      endpoint: 'messages',
      id: '123',
      token: base.token,
    });
    expect(call.body.type).toBe('application/json');
    expect(JSON.parse(await call.body.text())).toEqual({
      messaging_product: 'whatsapp',
      to: base.to,
      type: 'text',
      text: { body: 'Hello' },
    });
  });

  it('posts an exact-name template with its components', async () => {
    const graph = jest.fn().mockResolvedValue({ messages: [{ id: 'wamid.2' }] });
    await whatsappSendMessage(graph)({
      ...base,
      payload: {
        kind: 'template',
        name: 'welcome',
        language: 'en',
        components: [{ type: 'body' }],
      },
    });
    expect(JSON.parse(await graph.mock.calls[0]![0].body.text())).toMatchObject({
      type: 'template',
      template: { name: 'welcome', language: { code: 'en' }, components: [{ type: 'body' }] },
    });
  });

  it('treats an accepted response without a message id as ambiguous', async () => {
    for (const data of [{}, { messages: [] }, undefined]) {
      await expect(
        whatsappSendMessage(jest.fn().mockResolvedValue(data))(text)
      ).rejects.toMatchObject({ type: 'graph', safeMessage: 'unknown_outcome' });
    }
  });

  it('propagates typed graph failures unchanged', async () => {
    const failure = { type: 'budget', httpStatus: 429, safeMessage: 'rate_limited' };
    await expect(whatsappSendMessage(jest.fn().mockRejectedValue(failure))(text)).rejects.toBe(
      failure
    );
  });

  it('sends the JSON content type through the shared client and never retries', async () => {
    const request = jest.fn().mockResolvedValue(Response.json({ messages: [{ id: 'wamid.3' }] }));
    const graph = graphClient(
      { META_GRAPH_API_VERSION: 'v23.0' },
      {
        redis: { eval: jest.fn().mockResolvedValue(1) },
        request,
        workspaceLimit: 10,
        channelLimit: 10,
        timeoutMs: 1000,
      }
    );
    await whatsappSendMessage(graph)(text);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![0]).toBe('https://graph.facebook.com/v23.0/123/messages');
    expect(request.mock.calls[0]![1].body.type).toBe('application/json');
    request.mockResolvedValue(new Response('x', { status: 503 }));
    await expect(whatsappSendMessage(graph)(text)).rejects.toMatchObject({
      safeMessage: 'unknown_outcome',
    });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('templateComponents', () => {
  it('binds header, body and button slots in order and names non-numeric slots', () => {
    expect(
      templateComponents(
        [
          { type: 'HEADER', format: 'TEXT', text: 'Order {{1}}' },
          { type: 'BODY', text: 'Hi {{name}}, {{name}} again' },
          { type: 'FOOTER', text: 'No slots' },
          {
            type: 'BUTTONS',
            buttons: [{ url: 'https://example.test' }, { url: 'https://example.test/{{1}}' }],
          },
        ],
        ['A1', 'Asha', 'go']
      )
    ).toEqual([
      { type: 'header', parameters: [{ type: 'text', text: 'A1' }] },
      { type: 'body', parameters: [{ type: 'text', text: 'Asha', parameter_name: 'name' }] },
      { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'go' }] },
    ]);
  });

  it('ignores malformed definitions', () => {
    expect(templateComponents(undefined, [])).toEqual([]);
    expect(templateComponents([{}, { type: 'BODY' }, { type: 'BUTTONS' }], [])).toEqual([]);
  });

  it('fills missing values with empty text rather than throwing', () => {
    expect(templateComponents([{ type: 'BODY', text: '{{1}}' }], [])).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: '' }] },
    ]);
  });
});
