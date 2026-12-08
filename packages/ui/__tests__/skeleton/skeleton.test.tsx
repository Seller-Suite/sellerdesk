import { act, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Animated } from 'react-native';

import { Skeleton } from '../../src/skeleton';
import { SKELETON_HEIGHT_CLASSES, SKELETON_WIDTH_CLASSES } from '../../src/skeleton/constants';
import { findRenderedNodes } from '../utils/renderedTree';

// Finds the placeholder blocks by the no-hide-descendants flag that the Skeleton sets on each block.
function findBlockNodes() {
  return findRenderedNodes(
    screen.toJSON(),
    (node) => node.props.importantForAccessibility === 'no-hide-descendants'
  );
}

describe('Skeleton', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('hides the placeholder block from assistive technology', async () => {
    await render(<Skeleton />);

    const blocks = findBlockNodes();
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.props.accessibilityElementsHidden).toBe(true);
  });

  it('maps width, height and radius presets to classes and keeps caller className last', async () => {
    await render(<Skeleton className="mt-2" height="title" radius="full" width="half" />);

    const className = String(findBlockNodes()[0]?.props.className);
    expect(className).toContain(SKELETON_WIDTH_CLASSES.half);
    expect(className).toContain(SKELETON_HEIGHT_CLASSES.title);
    expect(className).toContain('rounded-full');
    expect(className).toContain('bg-muted');
    expect(className.endsWith('mt-2')).toBe(true);
  });

  it('starts the pulse loop when the user allows motion, and stops it on unmount', async () => {
    const pulse = { start: jest.fn(), stop: jest.fn(), reset: jest.fn() };
    const loop = jest.spyOn(Animated, 'loop').mockReturnValue(pulse);
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);

    const screenUnderTest = await render(<Skeleton />);
    await act(async () => undefined);

    expect(loop).toHaveBeenCalled();
    expect(pulse.start).toHaveBeenCalled();

    await screenUnderTest.unmount();

    expect(pulse.stop).toHaveBeenCalled();
  });

  it('does not start the pulse loop when reduced motion is enabled', async () => {
    const loop = jest.spyOn(Animated, 'loop');
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);

    await render(<Skeleton />);
    await act(async () => undefined);

    expect(loop).not.toHaveBeenCalled();
  });
});
