import { render, screen } from '@testing-library/react-native';
import { Eye } from 'lucide-react-native';

import { lightColors } from '@repo/theme';

import { Icon, type IconName } from '../../src/icon';

describe('Icon', () => {
  it('is decorative by default and hidden from assistive technology', async () => {
    await render(<Icon icon="check" />);

    expect(screen.toJSON()).toMatchObject({
      props: {
        accessibilityElementsHidden: true,
        className: 'size-5 items-center justify-center',
        importantForAccessibility: 'no-hide-descendants',
      },
    });
  });

  it('exposes a labelled icon as an image with the given name', async () => {
    await render(<Icon accessibilityLabel="Show password" icon="eye" />);

    expect(screen.getByRole('image', { name: 'Show password' })).toBeOnTheScreen();
  });

  it.each<[16 | 20 | 24, string]>([
    [16, 'size-4 items-center justify-center'],
    [20, 'size-5 items-center justify-center'],
    [24, 'size-6 items-center justify-center'],
  ])('maps the %i size to the %s box class', async (size, sizeClass) => {
    await render(<Icon icon="info" size={size} />);

    expect(screen.toJSON()).toMatchObject({ props: { className: sizeClass } });
  });

  it('renders a lucide component passed directly at the requested size and colour', async () => {
    await render(<Icon color="mutedForeground" icon={Eye} size={24} />);

    // lucide marks the rendered svg with its icon name, and passes the colour as stroke and the size as width and height.
    const renderedIcon = JSON.stringify(screen.toJSON());
    expect(renderedIcon).toContain('lucide-eye');
    expect(renderedIcon).toContain(`"stroke":"${lightColors.mutedForeground}"`);
    expect(renderedIcon).toContain('"width":24,"height":24');
  });

  it('draws the glyph in the requested theme colour token', async () => {
    await render(<Icon color="mutedForeground" icon="close" />);

    expect(JSON.stringify(screen.toJSON())).toContain(lightColors.mutedForeground);
  });

  it.each<[string, string]>([
    ['house', 'lucide-house'],
    ['settings', 'lucide-settings'],
    ['ellipsis', 'lucide-ellipsis'],
    ['panelLeftClose', 'lucide-panel-left-close'],
    ['panelLeftOpen', 'lucide-panel-left-open'],
    ['plus', 'lucide-plus'],
    ['bell', 'lucide-bell'],
    ['chartColumn', 'lucide-chart-column'],
    ['zap', 'lucide-zap'],
  ])('registers the %s shell icon as a lucide glyph', async (name, lucideClass) => {
    await render(<Icon accessibilityLabel={name} icon={name as IconName} />);

    expect(JSON.stringify(screen.toJSON())).toContain(lucideClass);
  });
});
