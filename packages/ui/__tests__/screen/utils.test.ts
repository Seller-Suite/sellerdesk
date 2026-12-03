import { resolveKeyboardBehavior } from '../../src/screen/utils';

describe('resolveKeyboardBehavior', () => {
  it('pads the view on iOS', () => {
    expect(resolveKeyboardBehavior('ios')).toBe('padding');
  });

  it.each(['android', 'web'] as const)('leaves behaviour unset on %s', (platform) => {
    expect(resolveKeyboardBehavior(platform)).toBeUndefined();
  });
});
