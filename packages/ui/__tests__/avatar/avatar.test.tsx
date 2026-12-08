import { act, render, screen } from '@testing-library/react-native';

import { Avatar } from '../../src/avatar';
import { AVATAR_SIZE_CLASSES } from '../../src/avatar/constants';
import type { AvatarSize } from '../../src/avatar/types';
import { findRenderedNodes } from '../utils/renderedTree';

// Finds the rendered Image elements; RNTL 14 has no UNSAFE type queries, so the toJSON tree is walked instead.
function findImageNodes() {
  return findRenderedNodes(screen.toJSON(), (node) => node.type === 'Image');
}

describe('Avatar', () => {
  it('is announced as an image named after the person', async () => {
    await render(<Avatar name="Jane Doe" />);

    expect(screen.getByRole('image', { name: 'Jane Doe' })).toBeOnTheScreen();
  });

  it('uses the caller accessibilityLabel when one is given', async () => {
    await render(<Avatar accessibilityLabel="Customer photo" name="Jane Doe" />);

    expect(screen.getByRole('image', { name: 'Customer photo' })).toBeOnTheScreen();
  });

  it('shows the initials of the first two words when there is no image', async () => {
    await render(<Avatar name="Asha Kumar Singh" />);

    expect(screen.getByText('AK')).toBeOnTheScreen();
    expect(findImageNodes()).toHaveLength(0);
  });

  it('shows a single initial for a one-word name', async () => {
    await render(<Avatar name="ravi" />);

    expect(screen.getByText('R')).toBeOnTheScreen();
  });

  it('renders the image from imageUrl', async () => {
    await render(<Avatar imageUrl="https://cdn.example.com/asha.jpg" name="Asha Kumar" />);

    expect(findImageNodes()[0]?.props.source).toEqual({ uri: 'https://cdn.example.com/asha.jpg' });
  });

  it('falls back to the initials when the image fails to load', async () => {
    await render(<Avatar imageUrl="https://cdn.example.com/broken.jpg" name="Jane Doe" />);
    const onError = findImageNodes()[0]?.props.onError;
    expect(typeof onError).toBe('function');

    await act(async () => {
      if (typeof onError === 'function') onError({ nativeEvent: { error: 'load failed' } });
    });

    expect(findImageNodes()).toHaveLength(0);
    expect(screen.getByText('JD')).toBeOnTheScreen();
  });

  it('tries the new image after an earlier image failed when imageUrl changes', async () => {
    const { rerender } = await render(
      <Avatar imageUrl="https://cdn.example.com/broken.jpg" name="Jane Doe" />
    );
    const onError = findImageNodes()[0]?.props.onError;
    await act(async () => {
      if (typeof onError === 'function') onError({ nativeEvent: { error: 'load failed' } });
    });
    expect(findImageNodes()).toHaveLength(0);

    await rerender(<Avatar imageUrl="https://cdn.example.com/next.jpg" name="Jane Doe" />);

    expect(findImageNodes()[0]?.props.source).toEqual({ uri: 'https://cdn.example.com/next.jpg' });
  });

  it.each<[AvatarSize]>([['sm'], ['md'], ['lg']])(
    'sizes the circle for the %s size',
    async (size) => {
      await render(<Avatar name="Jane Doe" size={size} />);

      const className = screen.getByRole('image', { name: 'Jane Doe' }).props.className;
      expect(className).toContain(AVATAR_SIZE_CLASSES[size]);
      expect(className).toContain('rounded-full');
    }
  );

  it('defaults to the md size', async () => {
    await render(<Avatar name="Jane Doe" />);

    expect(screen.getByRole('image', { name: 'Jane Doe' }).props.className).toContain(
      AVATAR_SIZE_CLASSES.md
    );
  });

  it('has no presence prop and renders no online state', async () => {
    await render(
      // @ts-expect-error Avatar has no presence or online prop by design (AGENTS section 7).
      <Avatar name="Asha" online />
    );

    const presenceNodes = findRenderedNodes(screen.toJSON(), (node) =>
      /online|presence|active/i.test(String(node.props.accessibilityLabel ?? ''))
    );
    expect(presenceNodes).toHaveLength(0);
  });
});
