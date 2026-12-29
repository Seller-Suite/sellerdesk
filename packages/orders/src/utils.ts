import { ApiError } from '@repo/api-client';
import { API_ERROR_CODES, MAX_MINOR_UNITS, type Permission } from '@repo/contracts';

import type { OrderTarget } from './api/orderRequests';
import {
  CURRENCY_SYMBOL,
  MINOR_UNIT_DIGITS,
  MINOR_UNITS_PER_MAJOR,
  ORDER_DETAIL_STRINGS,
  ORDER_MONTH_LABELS,
} from './constants';
import type { MinorAmountParseResult, OrderErrorView } from './types';

/** Groups the whole-rupee digits the Indian way: the last three, then pairs (12,34,567). */
function groupIndianDigits(digits: string): string {
  if (digits.length <= 3) {
    return digits;
  }
  const lastThree = digits.slice(-3);
  const leading = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${leading},${lastThree}`;
}

/** Shows an amount in paise as rupees with Indian digit grouping and two decimals, computed without floats. */
export function formatMinorAmount(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const absolute = Math.abs(minor);
  const whole = Math.trunc(absolute / MINOR_UNITS_PER_MAJOR).toString();
  const fraction = (absolute % MINOR_UNITS_PER_MAJOR).toString().padStart(MINOR_UNIT_DIGITS, '0');
  return `${sign}${CURRENCY_SYMBOL}${groupIndianDigits(whole)}.${fraction}`;
}

/** Reads a rupee amount typed by a seller ("1250", "1,250.5", "₹1250.50") into paise, rejecting anything that is not an exact amount above zero. */
export function parseRupeeAmount(text: string): MinorAmountParseResult {
  const cleaned = text.trim().replace(/[\s,]/g, '').replace(CURRENCY_SYMBOL, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return { ok: false, message: 'Enter an amount in rupees, such as 1250 or 1250.50.' };
  }
  const [whole = '', fraction = ''] = cleaned.split('.');
  if (whole.length > 10) {
    return { ok: false, message: 'This amount is too large.' };
  }
  const minor =
    Number(whole) * MINOR_UNITS_PER_MAJOR + Number(fraction.padEnd(MINOR_UNIT_DIGITS, '0'));
  if (minor > MAX_MINOR_UNITS) {
    return { ok: false, message: 'This amount is too large.' };
  }
  if (minor <= 0) {
    return { ok: false, message: 'Enter an amount above zero.' };
  }
  return { ok: true, minor };
}

/** Shows a timestamp as "1 Dec 2026, 3:30 pm" in the device's local time, without relying on Intl. */
export function formatOrderDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const hours = date.getHours();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const meridiem = hours < 12 ? 'am' : 'pm';
  return `${date.getDate()} ${ORDER_MONTH_LABELS[date.getMonth()]} ${date.getFullYear()}, ${hour12}:${minutes} ${meridiem}`;
}

/** Keeps only the string field messages of a server error, dropping any nested value a caller cannot show. */
function toFieldMessageMap(fields: Record<string, unknown> | undefined): Record<string, string> {
  const messages: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (typeof value === 'string') {
      messages[key] = value;
    }
  }
  return messages;
}

/** Maps a failed request to the kind, copy and field messages the screen shows; the server's status and code decide the kind. */
export function toOrderErrorView(error: unknown): OrderErrorView {
  if (!(error instanceof ApiError)) {
    const isNetworkFailure = error instanceof TypeError;
    return {
      kind: isNetworkFailure ? 'network' : 'unknown',
      message: isNetworkFailure
        ? ORDER_DETAIL_STRINGS.networkBody
        : ORDER_DETAIL_STRINGS.unknownBody,
      fields: {},
    };
  }
  const fields = toFieldMessageMap(error.fields);
  switch (error.status) {
    case 401:
      return { kind: 'unauthorized', message: ORDER_DETAIL_STRINGS.unauthorizedBody, fields };
    case 403:
      return { kind: 'forbidden', message: ORDER_DETAIL_STRINGS.forbiddenBody, fields };
    case 404:
      return { kind: 'notFound', message: ORDER_DETAIL_STRINGS.notFoundBody, fields };
    case 409:
      return error.code === API_ERROR_CODES.ORDER_VERSION_CONFLICT
        ? { kind: 'versionConflict', message: ORDER_DETAIL_STRINGS.versionConflictBody, fields }
        : { kind: 'idempotencyConflict', message: error.message, fields };
    case 422:
      return { kind: 'validation', message: error.message, fields };
    case 503:
      return { kind: 'gate', message: ORDER_DETAIL_STRINGS.gateNotice, fields };
    default:
      return { kind: 'unknown', message: ORDER_DETAIL_STRINGS.unknownBody, fields };
  }
}

/** Reduces a permission set to one stable string, whatever its order, so a changed role changes the cache scope. */
export function buildPermissionsKey(permissions: readonly Permission[]): string {
  return [...new Set(permissions)].sort().join(',');
}

/** Whether a failed read means the user has lost access to this order: no session, no permission or no such order. */
export function isAccessLostError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  );
}

/** Whether a member may open orders at all; without the read permission nothing is requested or shown. */
export function canReadOrders(permissions: readonly Permission[]): boolean {
  return permissions.includes('orders.read');
}

/** Whether the target names a user, a workspace and an order; an incomplete target never reads or writes. */
export function isOrderTargetComplete({
  userId,
  workspaceId,
  orderId,
}: {
  userId: string;
  workspaceId: string;
  orderId: string;
}): boolean {
  return userId.length > 0 && workspaceId.length > 0 && orderId.length > 0;
}

/** One string naming the user, workspace and role a request is made under; any change of them is a change of access. */
export function buildAccessScopeKey({
  userId,
  workspaceId,
  permissions,
}: {
  userId: string;
  workspaceId: string;
  permissions: readonly Permission[];
}): string {
  return [userId, workspaceId, buildPermissionsKey(permissions)].join('|');
}

/** The access scope plus the order, so a screen opened for another order, user, workspace or role starts afresh. */
export function buildOrderScopeKey(target: OrderTarget): string {
  return `${buildAccessScopeKey(target)}|${target.orderId}`;
}

/** The refusal shown, without a request, when the member has no permission to read orders. */
export function createNoReadAccessError(): ApiError {
  return new ApiError(403, API_ERROR_CODES.FORBIDDEN, ORDER_DETAIL_STRINGS.forbiddenBody);
}
