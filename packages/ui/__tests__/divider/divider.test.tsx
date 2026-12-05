import { render, screen } from '@testing-library/react-native';

import { Divider } from '../../src/divider';

describe('Divider', () => {
  it('draws a full-width hairline when there is no label', async () => {
    await render(<Divider />);

    expect(JSON.stringify(screen.toJSON())).toContain('h-px bg-border w-full');
  });

  it('centres the label between two equal line segments', async () => {
    await render(<Divider label="or continue with email" />);

    const json = JSON.stringify(screen.toJSON());

    expect(screen.getByText('or continue with email')).toBeOnTheScreen();
    expect(json).toContain('flex-row items-center gap-2 lg:gap-4');
    expect(json.match(/h-px bg-border flex-1/g)).toHaveLength(2);
  });

  it('sets the label in muted body-compact text that steps up to body at lg', async () => {
    await render(<Divider label="or continue with email" />);

    const labelClass: string = screen.getByText('or continue with email').props.className;

    expect(labelClass).toContain('font-inter text-body-compact');
    expect(labelClass).toContain('text-muted-foreground lg:text-body');
  });

  it('hides the decorative lines from assistive technology', async () => {
    await render(<Divider label="or" />);

    expect(JSON.stringify(screen.toJSON())).toContain('"accessibilityElementsHidden":true');
  });

  it('appends caller className to the root', async () => {
    await render(<Divider className="mt-6" />);

    expect(screen.toJSON()).toMatchObject({ props: { className: 'h-px bg-border w-full mt-6' } });
  });
});
