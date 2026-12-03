import { hasAnyClass, joinClassNames } from '../src/utils';

describe('joinClassNames', () => {
  it('joins fragments, splits on whitespace and drops empty entries', () => {
    expect(joinClassNames('flex-1  gap-2', false, null, undefined, '', ' p-4 ')).toBe(
      'flex-1 gap-2 p-4'
    );
  });

  it('returns an empty string when nothing is provided', () => {
    expect(joinClassNames(false, undefined)).toBe('');
  });
});

describe('hasAnyClass', () => {
  it('reports a match when one candidate class is present', () => {
    expect(hasAnyClass('underline text-danger', ['text-primary', 'text-danger'])).toBe(true);
  });

  it('reports no match for a missing or unrelated class name', () => {
    expect(hasAnyClass('underline', ['text-primary'])).toBe(false);
    expect(hasAnyClass(undefined, ['text-primary'])).toBe(false);
  });
});
