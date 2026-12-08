import { render, screen } from '@testing-library/react-native';

import { SkeletonRow } from '../../src/skeleton';
import { findRenderedNodes } from '../utils/renderedTree';

describe('SkeletonRow', () => {
  it('is announced as a busy progress element with the loading label', async () => {
    await render(<SkeletonRow />);

    const row = screen.getByRole('progressbar', { name: 'Loading' });
    expect(row.props.accessibilityState).toEqual({ busy: true });
  });

  it('uses the caller accessibilityLabel when one is given', async () => {
    await render(<SkeletonRow accessibilityLabel="Loading conversations" />);

    expect(screen.getByRole('progressbar', { name: 'Loading conversations' })).toBeOnTheScreen();
  });

  it('hides its placeholder blocks from assistive technology', async () => {
    await render(<SkeletonRow />);

    const blocks = findRenderedNodes(
      screen.toJSON(),
      (node) => node.props.importantForAccessibility === 'no-hide-descendants'
    );
    expect(blocks).toHaveLength(3);
    blocks.forEach((block) => {
      expect(block.props.accessibilityElementsHidden).toBe(true);
    });
  });
});
