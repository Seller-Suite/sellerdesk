import { ApiError } from '@repo/api-client';
import { API_ERROR_CODES, MAX_MINOR_UNITS } from '@repo/contracts';

import { ORDER_DETAIL_STRINGS } from '../src/constants';
import {
  formatMinorAmount,
  formatOrderDate,
  parseRupeeAmount,
  toOrderErrorView,
} from '../src/utils';

describe('formatMinorAmount', () => {
  it('shows zero with two decimals', () => {
    expect(formatMinorAmount(0)).toBe('₹0.00');
  });

  it('pads a single paisa digit', () => {
    expect(formatMinorAmount(5)).toBe('₹0.05');
  });

  it('groups thousands the Indian way', () => {
    expect(formatMinorAmount(123456)).toBe('₹1,234.56');
    expect(formatMinorAmount(1234567890)).toBe('₹1,23,45,678.90');
  });

  it('shows a negative amount with the sign before the symbol', () => {
    expect(formatMinorAmount(-150)).toBe('-₹1.50');
  });
});

describe('parseRupeeAmount', () => {
  it('reads whole and fractional rupees into paise', () => {
    expect(parseRupeeAmount('1250')).toEqual({ ok: true, minor: 125000 });
    expect(parseRupeeAmount('1250.5')).toEqual({ ok: true, minor: 125050 });
    expect(parseRupeeAmount('0.01')).toEqual({ ok: true, minor: 1 });
  });

  it('ignores separators, spaces and the rupee sign', () => {
    expect(parseRupeeAmount(' ₹1,250.50 ')).toEqual({ ok: true, minor: 125050 });
  });

  it('accepts the largest amount the contract allows and refuses one paisa more', () => {
    const maxRupees = Math.floor(MAX_MINOR_UNITS / 100);
    expect(parseRupeeAmount(String(maxRupees))).toEqual({ ok: true, minor: maxRupees * 100 });
    expect(parseRupeeAmount(String(maxRupees + 1))).toEqual({
      ok: false,
      message: 'This amount is too large.',
    });
  });

  it('refuses text that is not an exact amount', () => {
    for (const text of ['', 'abc', '-5', '12.345', '1.2.3']) {
      expect(parseRupeeAmount(text).ok).toBe(false);
    }
  });

  it('refuses zero and asks for an amount above zero', () => {
    expect(parseRupeeAmount('0.00')).toEqual({ ok: false, message: 'Enter an amount above zero.' });
  });

  it('refuses an amount with more than ten whole-rupee digits before any arithmetic', () => {
    expect(parseRupeeAmount('12345678901')).toEqual({
      ok: false,
      message: 'This amount is too large.',
    });
  });
});

describe('formatOrderDate', () => {
  it('shows a timestamp as day, month, year and the local time', () => {
    const local = new Date(2026, 11, 1, 15, 30);
    expect(formatOrderDate(local.toISOString())).toBe('1 Dec 2026, 3:30 pm');
  });

  it('shows midnight and noon as twelve', () => {
    expect(formatOrderDate(new Date(2026, 0, 2, 0, 5).toISOString())).toBe('2 Jan 2026, 12:05 am');
    expect(formatOrderDate(new Date(2026, 0, 2, 12, 0).toISOString())).toBe('2 Jan 2026, 12:00 pm');
  });

  it('returns an unreadable value unchanged', () => {
    expect(formatOrderDate('not-a-date')).toBe('not-a-date');
  });
});

describe('toOrderErrorView', () => {
  it('reports a network failure when the request could not be sent', () => {
    expect(toOrderErrorView(new TypeError('Failed to fetch'))).toEqual({
      kind: 'network',
      message: 'We could not reach SellerSet. Check your connection and try again.',
      fields: {},
    });
  });

  it('reports any other unexpected error as unknown', () => {
    expect(toOrderErrorView(new Error('boom'))).toEqual({
      kind: 'unknown',
      message: ORDER_DETAIL_STRINGS.unknownBody,
      fields: {},
    });
  });

  it('maps 401 to an expired session', () => {
    const view = toOrderErrorView(new ApiError(401, 'unauthorized', 'No session.'));
    expect(view.kind).toBe('unauthorized');
    expect(view.message).toBe(ORDER_DETAIL_STRINGS.unauthorizedBody);
  });

  it('maps 403 to forbidden', () => {
    const view = toOrderErrorView(new ApiError(403, 'forbidden', 'No.'));
    expect(view.kind).toBe('forbidden');
    expect(view.message).toBe(ORDER_DETAIL_STRINGS.forbiddenBody);
  });

  it('maps 404 to not found', () => {
    const view = toOrderErrorView(new ApiError(404, 'not_found', 'Missing.'));
    expect(view.kind).toBe('notFound');
    expect(view.message).toBe(ORDER_DETAIL_STRINGS.notFoundBody);
  });

  it('maps a 409 for a changed order to a version conflict with reload copy', () => {
    const view = toOrderErrorView(
      new ApiError(409, API_ERROR_CODES.ORDER_VERSION_CONFLICT, 'Changed.')
    );
    expect(view.kind).toBe('versionConflict');
    expect(view.message).toBe(ORDER_DETAIL_STRINGS.versionConflictBody);
  });

  it('keeps any other 409 as an idempotency conflict with the server message', () => {
    const view = toOrderErrorView(new ApiError(409, 'idempotency_conflict', 'Reused key.'));
    expect(view).toEqual({ kind: 'idempotencyConflict', message: 'Reused key.', fields: {} });
  });

  it('maps 422 to validation with the server message and only the string field messages', () => {
    const view = toOrderErrorView(
      new ApiError(422, 'validation_failed', 'Check the form.', {
        fields: { amountMinor: 'Too high.', nested: { detail: 'ignored' } },
      })
    );
    expect(view).toEqual({
      kind: 'validation',
      message: 'Check the form.',
      fields: { amountMinor: 'Too high.' },
    });
  });

  it('maps 503 to the write gate with a plain notice', () => {
    const view = toOrderErrorView(new ApiError(503, 'write_gate_off', 'Off.'));
    expect(view.kind).toBe('gate');
    expect(view.message).toBe(ORDER_DETAIL_STRINGS.gateNotice);
  });

  it('maps any other API status to unknown', () => {
    const view = toOrderErrorView(new ApiError(500, 'internal', 'Oops.'));
    expect(view.kind).toBe('unknown');
    expect(view.message).toBe(ORDER_DETAIL_STRINGS.unknownBody);
  });
});
