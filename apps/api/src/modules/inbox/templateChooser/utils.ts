import { TEMPLATE_CURSOR_MAX_LENGTH, type ApprovedTemplate } from '@repo/contracts';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';

import { validTemplateParams } from '../utils';
import {
  BUTTON_LABEL_MAX_LENGTH,
  BUTTON_TYPE_MAX_LENGTH,
  MAX_PREVIEW_BUTTONS,
  PREVIEW_TEXT_MAX_LENGTH,
  PRIVATE_NO_STORE_CACHE_CONTROL,
  TEMPLATE_SLOT_PATTERN,
} from './constants';

type Component = Record<string, unknown>;

const cursorKeySchema = z.strictObject({
  n: z.string().min(1).max(512),
  l: z.string().min(1).max(32),
});
export type TemplateCursorKey = z.infer<typeof cursorKeySchema>;

// Treat a stored component as a plain object, or nothing when the stored shape is unexpected.
function asComponent(value: unknown): Component | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Component) : null;
}

// Return the stored component type in uppercase, or an empty string when it is missing.
function componentType(component: Component) {
  return typeof component.type === 'string' ? component.type.toUpperCase() : '';
}

// Limit preview text so a malformed stored template cannot inflate a response.
function previewText(value: unknown) {
  return typeof value === 'string' ? value.slice(0, PREVIEW_TEXT_MAX_LENGTH) : null;
}

// Count the distinct variables in one text, the same way the send gate counts them.
function slotCount(value: unknown) {
  return typeof value === 'string'
    ? new Set(Array.from(value.matchAll(TEMPLATE_SLOT_PATTERN), (match) => match[1])).size
    : 0;
}

// Read the buttons of a component, keeping only the kind and label shown in the preview.
function previewButtons(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_PREVIEW_BUTTONS).flatMap((entry) => {
    const button = asComponent(entry);
    if (!button || typeof button.text !== 'string') return [];
    return [
      {
        type:
          typeof button.type === 'string'
            ? button.type.slice(0, BUTTON_TYPE_MAX_LENGTH)
            : 'UNKNOWN',
        text: button.text.slice(0, BUTTON_LABEL_MAX_LENGTH),
      },
    ];
  });
}

// Count the variables across every text and button link, as the send gate does.
function parameterCount(components: unknown) {
  if (!Array.isArray(components)) return 0;
  return components.reduce((total: number, entry) => {
    const component = asComponent(entry);
    if (!component) return total;
    const links = Array.isArray(component.buttons)
      ? component.buttons.map((button) => asComponent(button)?.url)
      : [];
    return (
      total + [component.text, ...links].reduce((sum: number, text) => sum + slotCount(text), 0)
    );
  }, 0);
}

// Report whether a stored header carries media, which the send gate does not accept yet.
function hasMediaHeader(components: unknown) {
  return (
    Array.isArray(components) &&
    components.some((entry) => {
      const component = asComponent(entry);
      return (
        component !== null &&
        componentType(component) === 'HEADER' &&
        Boolean(component.format) &&
        component.format !== 'TEXT'
      );
    })
  );
}

// Build the chooser entry for one approved template from its stored components, never throwing on bad data.
export function describeTemplate(row: {
  id: string;
  name: string;
  language: string;
  category: string | null;
  components: unknown;
  updatedAt: Date;
}): ApprovedTemplate {
  const parts = (Array.isArray(row.components) ? row.components : []).flatMap((entry) => {
    const component = asComponent(entry);
    return component ? [component] : [];
  });
  const textOf = (type: string) =>
    previewText(parts.find((component) => componentType(component) === type)?.text);
  const count = parameterCount(row.components);
  // The send gate stays the single authority on what can be sent.
  const sendable = validTemplateParams(
    row.components,
    Array.from({ length: count }, () => 'x')
  );
  return {
    id: row.id,
    name: row.name,
    language: row.language,
    revision: row.updatedAt.toISOString(),
    category: row.category,
    headerText: hasMediaHeader(row.components) ? null : textOf('HEADER'),
    bodyText: textOf('BODY'),
    footerText: textOf('FOOTER'),
    buttons: parts
      .filter((component) => componentType(component) === 'BUTTONS')
      .flatMap((component) => previewButtons(component.buttons))
      .slice(0, MAX_PREVIEW_BUTTONS),
    parameterCount: count,
    sendable,
    unsupportedReason: sendable
      ? null
      : hasMediaHeader(row.components)
        ? 'unsupported_header'
        : 'unsupported_content',
  };
}

// Turn search text into a contains pattern with wildcard characters taken literally.
export function containsPattern(search: string) {
  return '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
}

// Write bytes as unpadded URL-safe base64 using only web-standard APIs, as the other inbox cursors do.
function toBase64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

// Encode the last returned template position as an opaque URL-safe page token.
export function encodeTemplateCursor(key: TemplateCursorKey) {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(key)));
}

// Decode a page token, or null when it is not exactly a token this endpoint produced.
export function decodeTemplateCursor(token: string): TemplateCursorKey | null {
  if (
    token.length > TEMPLATE_CURSOR_MAX_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(token) ||
    token.length % 4 === 1
  )
    return null;
  try {
    const binary = atob(token.replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    if (toBase64Url(bytes) !== token) return null;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const parsed = cursorKeySchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Mark every reply of the route, including authentication and authorization refusals, as private and uncacheable.
export const markReplyPrivateNoStore: MiddlewareHandler = async (c, next) => {
  c.header('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
  await next();
  c.res.headers.set('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
};
