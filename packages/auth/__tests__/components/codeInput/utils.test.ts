import {
  removeDigitAt,
  resolveIncomingText,
  writeDigitsAt,
} from '../../../src/components/codeInput/utils';

describe('writeDigitsAt', () => {
  it('replaces the digits it covers, keeps the rest and moves focus to the next box', () => {
    expect(writeDigitsAt('482', 1, '9')).toEqual({ code: '492', focusIndex: 2 });
  });

  it('writes a full paste from the first box and stops focus at the last box', () => {
    expect(writeDigitsAt('', 0, '123456')).toEqual({ code: '123456', focusIndex: 5 });
  });

  it('clamps a position past the end of the code to the end', () => {
    expect(writeDigitsAt('48', 5, '1')).toEqual({ code: '481', focusIndex: 3 });
  });
});

describe('removeDigitAt', () => {
  it('removes one digit and shifts the later digits left', () => {
    expect(removeDigitAt('482916', 2)).toBe('48916');
  });
});

describe('resolveIncomingText', () => {
  it('drops the digit already in a box when the new text starts with it', () => {
    expect(resolveIncomingText('45', '4')).toBe('5');
  });

  it('keeps the text unchanged for an empty box or text that does not start with the digit', () => {
    expect(resolveIncomingText('4', '')).toBe('4');
    expect(resolveIncomingText('87', '4')).toBe('87');
    expect(resolveIncomingText('ab', '')).toBe('ab');
  });
});
