/* eslint-disable import/no-duplicates -- both specifiers must reach their own moduleNameMapper entry, so the same file is imported twice on purpose */
import appStylesheet from '@/global.css';
import relativeStylesheet from '../../src/global.css';

// Stylesheet imports must resolve to the shared empty stub instead of being parsed as JavaScript in Jest.
describe('stylesheet imports in Jest', () => {
  it('resolves the @/global.css alias to the empty stylesheet stub', () => {
    expect(appStylesheet).toEqual({});
  });

  it('resolves a relative stylesheet import to the same stub module', () => {
    expect(relativeStylesheet).toBe(appStylesheet);
  });
});
