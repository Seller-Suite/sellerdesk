import { TEMPLATE_CURSOR_MAX_LENGTH } from '@repo/contracts';
import { Hono } from 'hono';

import {
  containsPattern,
  decodeTemplateCursor,
  describeTemplate,
  encodeTemplateCursor,
  markReplyPrivateNoStore,
} from '../../../../src/modules/inbox/templateChooser/utils';
import { validTemplateParams } from '../../../../src/modules/inbox/utils';

const base = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'n',
  language: 'en',
  category: null,
  updatedAt: new Date('2026-05-01T10:00:00.000Z'),
};

describe('describeTemplate', () => {
  it('previews text and counts variables like the send gate', () => {
    const components = [
      { type: 'header', format: 'TEXT', text: 'Hi {{1}}' },
      { type: 'BODY', text: '{{ 2 }} and {{2}} and {{x_y}}' },
      {
        type: 'BUTTONS',
        buttons: [{ type: 'URL', text: 'Go', url: 'https://example.test/{{3}}' }],
      },
    ];
    const item = describeTemplate({ ...base, components });
    expect(item.revision).toBe('2026-05-01T10:00:00.000Z');
    expect(item.parameterCount).toBe(4);
    expect(item.sendable).toBe(true);
    expect(validTemplateParams(components, ['a', 'b', 'c', 'd'])).toBe(true);
    expect(item.headerText).toBe('Hi {{1}}');
    expect(item.buttons).toEqual([{ type: 'URL', text: 'Go' }]);
  });

  it.each([
    [null, 'unsupported_content'],
    [[], 'unsupported_content'],
    ['text', 'unsupported_content'],
    [[null, 5, 'x', { type: 7, text: 9 }], 'unsupported_content'],
    [
      [
        { type: 'HEADER', format: 'VIDEO' },
        { type: 'BODY', text: 'x' },
      ],
      'unsupported_header',
    ],
  ])('marks %j as not sendable without throwing', (components, reason) => {
    const item = describeTemplate({ ...base, components });
    expect(item.sendable).toBe(false);
    expect(item.unsupportedReason).toBe(reason);
  });

  it('bounds preview text and buttons from oversized stored data', () => {
    const item = describeTemplate({
      ...base,
      components: [
        { type: 'BODY', text: 'x'.repeat(10_000) },
        {
          type: 'BUTTONS',
          buttons: Array.from({ length: 30 }, () => ({
            type: 'QUICK_REPLY',
            text: 'y'.repeat(500),
          })),
        },
      ],
    });
    expect(item.bodyText).toHaveLength(4096);
    expect(item.buttons).toHaveLength(10);
    expect(item.buttons[0]!.text).toHaveLength(200);
  });
});

describe('search and cursor helpers', () => {
  it('takes wildcard characters literally', () => {
    expect(containsPattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });

  it('round-trips a cursor and rejects anything this endpoint did not produce', () => {
    const key = { n: 'naïve 名前', l: 'en_US' };
    expect(decodeTemplateCursor(encodeTemplateCursor(key))).toEqual(key);
    const valid = encodeTemplateCursor(key);
    for (const bad of [
      '',
      'a'.repeat(TEMPLATE_CURSOR_MAX_LENGTH + 1),
      'not base64!',
      valid + 'A',
      Buffer.from('{"n":"x"}').toString('base64url'),
      Buffer.from('{"n":"x","l":"en","extra":1}').toString('base64url'),
      Buffer.from('[1]').toString('base64url'),
      Buffer.from([0xff, 0xfe]).toString('base64url'),
    ])
      expect(decodeTemplateCursor(bad)).toBeNull();
  });
});

describe('markReplyPrivateNoStore', () => {
  // A router whose handlers answer the way a careless guard might: raw replies with their own cache policy.
  function build() {
    return new Hono()
      .use('*', markReplyPrivateNoStore)
      .get(
        '/raw',
        () =>
          new Response('no', { status: 401, headers: { 'Cache-Control': 'public, max-age=60' } })
      )
      .get('/json', (c) => c.json({ ok: true }))
      .get('/boom', () => {
        throw new Error('boom');
      })
      .onError(() => new Response('failed', { status: 500 }));
  }

  it.each(['/raw', '/json', '/boom'])('forces private, no-store on %s', async (path) => {
    const response = await build().request(path);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
});
