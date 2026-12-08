import { render, screen } from '@testing-library/react-native';

import { Badge } from '../../src/badge';
import { BADGE_TEXT_CLASSES, BADGE_TONE_CLASSES } from '../../src/badge/constants';
import { formatBadgeCount } from '../../src/badge/utils';

describe('Badge', () => {
  it('shows the count as its accessible label by default', async () => {
    await render(<Badge count={3} />);

    expect(screen.getByText('3')).toBeOnTheScreen();
    expect(screen.getByLabelText('3')).toBeOnTheScreen();
  });

  it('shows 99 exactly at the maximum', async () => {
    await render(<Badge count={99} />);

    expect(screen.getByText('99')).toBeOnTheScreen();
  });

  it('shows 99+ above 99', async () => {
    await render(<Badge count={100} />);

    expect(screen.getByText('99+')).toBeOnTheScreen();
    expect(screen.getByLabelText('99+')).toBeOnTheScreen();
  });

  it('shows 99+ for very large counts', async () => {
    await render(<Badge count={12_400} />);

    expect(screen.getByText('99+')).toBeOnTheScreen();
  });

  it('uses a custom max when one is given', async () => {
    await render(<Badge count={10} max={9} />);

    expect(screen.getByText('9+')).toBeOnTheScreen();
  });

  it.each<[number]>([[0], [-2], [Number.NaN]])(
    'renders nothing for the count %p',
    async (count) => {
      await render(<Badge count={count} />);

      expect(screen.toJSON()).toBeNull();
    }
  );

  it('uses the caller accessibilityLabel when one is given', async () => {
    await render(<Badge accessibilityLabel="3 unread conversations" count={3} />);

    expect(screen.getByLabelText('3 unread conversations')).toBeOnTheScreen();
  });

  it('uses the primary fill and on-primary text for the default unread tone', async () => {
    await render(<Badge count={2} />);

    const className = screen.getByLabelText('2').props.className;
    expect(className).toContain(BADGE_TONE_CLASSES.primary);
    expect(screen.getByText('2').props.className).toContain(BADGE_TEXT_CLASSES.primary);
  });

  it('uses the muted surface and foreground text for the neutral tone', async () => {
    await render(<Badge count={2} tone="neutral" />);

    expect(screen.getByLabelText('2').props.className).toContain(BADGE_TONE_CLASSES.neutral);
    expect(screen.getByText('2').props.className).toContain(BADGE_TEXT_CLASSES.neutral);
  });
});

describe('formatBadgeCount', () => {
  it.each<[number, number, string | null]>([
    [0, 99, null],
    [-1, 99, null],
    [Number.POSITIVE_INFINITY, 99, null],
    [2.7, 99, '2'],
    [99, 99, '99'],
    [100, 99, '99+'],
    [10, 9, '9+'],
  ])('formats count %p with max %p as %p', (count, max, expected) => {
    expect(formatBadgeCount(count, max)).toBe(expected);
  });
});
