import type { Receipt } from '../../../inbox/types';
type Part = Pick<Receipt, 'kind' | 'content'>;

// Read only known leaf fields from variable provider content.
export function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}
// Avoid serializing arbitrary subtrees as content.
function text(value: unknown) {
  return typeof value === 'string' ? value : '';
}

// Preserve original card positions even when a name is absent.
export function mapParts(message: Record<string, unknown>, type: string): Part[] {
  const data = message[type];
  if (type === 'contacts' && Array.isArray(data) && data.length)
    return data.map((card) => ({
      kind: 'contact_card',
      content: text(field(field(card, 'name'), 'formatted_name')) || 'Contact',
    }));
  if (type === 'location')
    return [
      {
        kind: 'location',
        content: ['name', 'address', 'latitude', 'longitude']
          .map((key) => field(data, key))
          .filter((v) => typeof v === 'number' || typeof v === 'string')
          .join(', '),
      },
    ];
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(type))
    return [{ kind: 'media', content: text(field(data, 'caption')) }];
  let content = '';
  if (type === 'text') content = text(field(data, 'body'));
  if (type === 'button') content = text(field(data, 'text'));
  if (type === 'interactive')
    content =
      text(field(field(data, 'button_reply'), 'title')) ||
      text(field(field(data, 'list_reply'), 'title'));
  return content
    ? [{ kind: 'text', content }]
    : [{ kind: 'unsupported', content: 'Unsupported message' }];
}
