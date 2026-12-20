import {
  actionState,
  advances,
  normalize,
  preview,
  replyWindow,
  searchPattern,
} from '../../../src/modules/inbox/utils';

describe('Inbox projections', () => {
  it.each([
    [0, 'open'],
    [78900000, 'closing_soon'],
    [86099999, 'closing_soon'],
    [86100000, 'expired'],
  ])('applies the safety margin at %i ms', (time, status) => {
    expect(replyWindow(new Date(0), new Date(time)).status).toBe(status);
  });
  it('never opens a window without a customer message', () => {
    expect(replyWindow(null, new Date())).toEqual({ status: 'expired', expiresAt: null });
  });
  it('separates manual flags, replies and resolution', () => {
    const waiting = {
      status: 'open',
      lastIncomingSeq: 5n,
      lastHumanReplySeq: 3n,
      needsActionClearedThroughSeq: 0n,
      needsActionManual: false,
    } as const;
    expect(actionState(waiting).needsActionReason).toBe('customer_waiting');
    expect(actionState({ ...waiting, lastHumanReplySeq: 6n }).needsAction).toBe(false);
    expect(actionState({ ...waiting, needsActionClearedThroughSeq: 5n }).needsAction).toBe(false);
    expect(
      actionState({ ...waiting, needsActionManual: true, lastHumanReplySeq: 6n }).needsActionReason
    ).toBe('manual');
    expect(actionState({ ...waiting, status: 'resolved' }).needsActionReason).toBeNull();
  });
  it('allows confirmed delivery after failure and ignores regressions', () => {
    expect(advances('failed', 'delivered')).toBe(true);
    expect(advances('failed', 'sent')).toBe(false);
    expect(advances('pending', 'sent')).toBe(true);
    expect(advances('sent', 'failed')).toBe(true);
    expect(advances('read', 'failed')).toBe(false);
    expect(advances('delivered', 'read')).toBe(true);
    expect(advances('read', 'read')).toBe(false);
  });
  it('normalizes contacts and escapes literal query metacharacters', () => {
    expect(normalize('  CAFÉ   NAME ')).toBe('cafe name');
    expect(searchPattern('@A_b%')).toBe('%a\\_b\\%%');
    expect(searchPattern('+91 (234)')).toBe('%91234%');
    expect(() => searchPattern('ab')).toThrow('validation_failed');
    expect(preview('text', '🥭'.repeat(121))).toBe('🥭'.repeat(120));
  });
});
