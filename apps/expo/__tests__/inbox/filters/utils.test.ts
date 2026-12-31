import {
  INBOX_CHANNEL_FILTER_READ_GAP,
  INITIAL_INBOX_FILTER_STATE,
  INITIAL_INBOX_SEARCH_STATE,
} from '@/inbox/filters/constants';
import type { InboxFilterState } from '@/inbox/filters/types';
import {
  areInboxFiltersEqual,
  countActiveInboxFilters,
  draftFromInboxFilter,
  normalizeInboxFilter,
  parseInboxSearchDraft,
  reduceInboxFilters,
  reduceInboxSearch,
  validateInboxFilterDraft,
} from '@/inbox/filters/utils';

const CHANNEL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** Opens the sheet and returns the new state together with its session. */
function open(state: InboxFilterState) {
  const next = reduceInboxFilters(state, { type: 'open' });
  return { state: next, session: next.sheetSession! };
}

describe('normalizeInboxFilter and equality', () => {
  it('drops blank and untrimmed values so equal filters match', () => {
    expect(normalizeInboxFilter({ from: ' 2026-01-01 ', to: '', channelId: ' ' })).toEqual({
      from: '2026-01-01',
    });
    expect(areInboxFiltersEqual({ from: '2026-01-01' }, { from: ' 2026-01-01', to: '' })).toBe(
      true
    );
    expect(areInboxFiltersEqual({ from: '2026-01-01' }, { to: '2026-01-01' })).toBe(false);
    expect(areInboxFiltersEqual({ channelId: CHANNEL_ID }, {})).toBe(false);
  });

  it('counts the channel and the date range as one filter each', () => {
    expect(countActiveInboxFilters({})).toBe(0);
    expect(countActiveInboxFilters({ from: '2026-01-01' })).toBe(1);
    expect(countActiveInboxFilters({ from: '2026-01-01', to: '2026-02-01' })).toBe(1);
    expect(countActiveInboxFilters({ channelId: CHANNEL_ID, to: '2026-02-01' })).toBe(2);
  });

  it('turns an applied filter into the sheet text fields', () => {
    expect(draftFromInboxFilter({})).toEqual({ from: '', to: '' });
    expect(draftFromInboxFilter({ from: '2026-01-01' })).toEqual({ from: '2026-01-01', to: '' });
  });
});

describe('validateInboxFilterDraft', () => {
  it('accepts blank, one-sided and ordered ranges and sends plain dates unchanged', () => {
    expect(validateInboxFilterDraft({ from: '', to: '' })).toEqual({ ok: true, value: {} });
    expect(validateInboxFilterDraft({ from: ' 2026-01-31 ', to: '' })).toEqual({
      ok: true,
      value: { from: '2026-01-31' },
    });
    expect(validateInboxFilterDraft({ from: '2026-01-01', to: '2026-01-02' })).toEqual({
      ok: true,
      value: { from: '2026-01-01', to: '2026-01-02' },
    });
  });

  it('carries the already applied channel through a date edit', () => {
    expect(
      validateInboxFilterDraft({ from: '2026-01-01', to: '' }, { channelId: CHANNEL_ID })
    ).toEqual({ ok: true, value: { channelId: CHANNEL_ID, from: '2026-01-01' } });
  });

  it.each([
    ['2026-02-30', 'from'],
    ['2026-1-1', 'from'],
    ['01/02/2026', 'from'],
    ['2026-01-01T00:00:00Z', 'from'],
    ['tomorrow', 'from'],
  ])('rejects %s in the from field only', (text) => {
    const result = validateInboxFilterDraft({ from: text, to: '' });
    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.errors)).toEqual(['from']);
  });

  it('rejects an impossible before date on that field only', () => {
    const result = validateInboxFilterDraft({ from: '', to: '2026-13-01' });
    expect(!result.ok && Object.keys(result.errors)).toEqual(['to']);
  });

  it.each([
    ['2026-02-01', '2026-02-01'],
    ['2026-03-01', '2026-02-01'],
  ])('rejects the range %s to %s because the before date is excluded', (from, to) => {
    const result = validateInboxFilterDraft({ from, to });
    expect(result).toEqual({
      ok: false,
      errors: { to: 'The before date must be later than the from date.' },
    });
  });

  it('accepts a leap day and rejects it in a common year', () => {
    expect(validateInboxFilterDraft({ from: '2028-02-29', to: '' }).ok).toBe(true);
    expect(validateInboxFilterDraft({ from: '2027-02-29', to: '' }).ok).toBe(false);
  });
});

describe('reduceInboxFilters', () => {
  it('opens once, numbering each opening', () => {
    const first = open(INITIAL_INBOX_FILTER_STATE);
    expect(first.session).toBe(1);
    expect(reduceInboxFilters(first.state, { type: 'open' })).toBe(first.state);
    const closed = reduceInboxFilters(first.state, { type: 'close', session: 1 });
    expect(closed.sheetSession).toBeNull();
    expect(open(closed).session).toBe(2);
  });

  it('applies a filter, closes the sheet and bumps the generation once', () => {
    const { state, session } = open(INITIAL_INBOX_FILTER_STATE);
    const next = reduceInboxFilters(state, {
      type: 'apply',
      session,
      value: { from: '2026-01-01' },
    });
    expect(next).toMatchObject({
      applied: { from: '2026-01-01' },
      generation: 1,
      sheetSession: null,
    });
  });

  it('keeps the generation when the applied value does not change, but still closes', () => {
    let current = open(INITIAL_INBOX_FILTER_STATE);
    current = {
      ...current,
      state: reduceInboxFilters(current.state, {
        type: 'apply',
        session: current.session,
        value: { from: '2026-01-01' },
      }),
    };
    const again = open(current.state);
    const next = reduceInboxFilters(again.state, {
      type: 'apply',
      session: again.session,
      value: { from: ' 2026-01-01 ', to: '' },
    });
    expect(next.generation).toBe(1);
    expect(next.applied).toBe(current.state.applied);
    expect(next.sheetSession).toBeNull();
  });

  it('never reuses a generation across A, B, A', () => {
    const seen: number[] = [];
    let state = INITIAL_INBOX_FILTER_STATE;
    for (const value of [{ from: '2026-01-01' }, { from: '2026-02-01' }, { from: '2026-01-01' }]) {
      const opened = open(state);
      state = reduceInboxFilters(opened.state, { type: 'apply', session: opened.session, value });
      seen.push(state.generation);
    }
    expect(seen).toEqual([1, 2, 3]);
    expect(state.applied).toEqual({ from: '2026-01-01' });
  });

  it('reset clears the filter, closes the sheet and bumps only when something was applied', () => {
    const first = open(INITIAL_INBOX_FILTER_STATE);
    const untouched = reduceInboxFilters(first.state, { type: 'reset', session: first.session });
    expect(untouched).toMatchObject({ applied: {}, generation: 0, sheetSession: null });
    const set = reduceInboxFilters(open(untouched).state, {
      type: 'apply',
      session: 2,
      value: { to: '2026-02-01' },
    });
    const cleared = reduceInboxFilters(open(set).state, { type: 'reset', session: 3 });
    expect(cleared).toMatchObject({ applied: {}, generation: 2, sheetSession: null });
  });

  it('ignores an action from a closed or earlier sheet session', () => {
    const first = open(INITIAL_INBOX_FILTER_STATE);
    const closed = reduceInboxFilters(first.state, { type: 'close', session: 1 });
    expect(
      reduceInboxFilters(closed, { type: 'apply', session: 1, value: { from: '2026-01-01' } })
    ).toBe(closed);
    const second = open(closed);
    expect(
      reduceInboxFilters(second.state, { type: 'apply', session: 1, value: { from: '2026-01-01' } })
    ).toBe(second.state);
    expect(reduceInboxFilters(second.state, { type: 'reset', session: 1 })).toBe(second.state);
    expect(reduceInboxFilters(second.state, { type: 'close', session: 1 })).toBe(second.state);
  });
});

describe('the channel read gap', () => {
  it('is recorded rather than filled from page data', () => {
    expect(INBOX_CHANNEL_FILTER_READ_GAP).toMatch(/roster/);
  });
});

describe('parseInboxSearchDraft', () => {
  it('trims a valid term and refuses an invalid one', () => {
    expect(parseInboxSearchDraft('  asha  ')).toBe('asha');
    expect(parseInboxSearchDraft('+91 98765')).toBe('+91 98765');
    for (const bad of ['', '  ', 'ab', 'a'.repeat(101), 'abc\0'])
      expect(parseInboxSearchDraft(bad)).toBeUndefined();
  });
});

describe('reduceInboxSearch', () => {
  const edited = (text: string) =>
    reduceInboxSearch(INITIAL_INBOX_SEARCH_STATE, { type: 'edit', text });

  it('only changes the draft while typing: nothing is applied and the generation holds', () => {
    const state = reduceInboxSearch(edited('blue'), { type: 'edit', text: 'blue k' });
    expect(state).toEqual({ draft: 'blue k', committed: undefined, generation: 0, invalid: false });
  });

  it('applies a valid draft on submit, trimmed, and raises the generation', () => {
    const state = reduceInboxSearch(edited('  blue  '), { type: 'submit' });
    expect(state).toEqual({ draft: '  blue  ', committed: 'blue', generation: 1, invalid: false });
  });

  it('does not raise the generation when the same term is submitted again', () => {
    const once = reduceInboxSearch(edited('blue'), { type: 'submit' });
    const again = reduceInboxSearch(once, { type: 'submit' });
    expect(again.generation).toBe(1);
    expect(again.committed).toBe('blue');
  });

  it('refuses an invalid draft without touching the applied term or the generation', () => {
    const applied = reduceInboxSearch(edited('blue'), { type: 'submit' });
    const bad = reduceInboxSearch(reduceInboxSearch(applied, { type: 'edit', text: 'ab' }), {
      type: 'submit',
    });
    expect(bad).toMatchObject({ committed: 'blue', generation: 1, invalid: true });
    expect(reduceInboxSearch(bad, { type: 'edit', text: 'abc' }).invalid).toBe(false);
  });

  it('clears the applied term on a blank submit or a clear, raising the generation once', () => {
    const applied = reduceInboxSearch(edited('blue'), { type: 'submit' });
    const blank = reduceInboxSearch(reduceInboxSearch(applied, { type: 'edit', text: ' ' }), {
      type: 'submit',
    });
    expect(blank).toEqual({ draft: '', committed: undefined, generation: 2, invalid: false });
    const cleared = reduceInboxSearch(applied, { type: 'clear' });
    expect(cleared).toEqual({ draft: '', committed: undefined, generation: 2, invalid: false });
    expect(reduceInboxSearch(cleared, { type: 'clear' })).toBe(cleared);
  });

  it('clearing a draft that was never applied reads nothing new', () => {
    const state = reduceInboxSearch(edited('half'), { type: 'clear' });
    expect(state).toEqual(INITIAL_INBOX_SEARCH_STATE);
  });
});
