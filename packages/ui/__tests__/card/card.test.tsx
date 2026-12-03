import { render, screen } from '@testing-library/react-native';

import { Text } from '../../src/text';
import { Card } from '../../src/card/card';

describe('Card', () => {
  it('groups arbitrary content', async () => {
    await render(
      <Card accessibilityLabel="Account summary">
        <Text>Current plan</Text>
      </Card>
    );

    expect(screen.getByLabelText('Account summary')).toBeOnTheScreen();
    expect(screen.getByText('Current plan')).toBeOnTheScreen();
  });

  it('uses the surface, border and flat shadow classes by default', async () => {
    await render(<Card accessibilityLabel="Flat card" />);

    const className: string = screen.getByLabelText('Flat card').props.className;

    expect(className).toContain('rounded-lg border border-border bg-surface p-6');
    expect(className).toContain('shadow-sm');
    expect(className).not.toContain('shadow-md');
  });

  it('switches to the larger shadow when elevated', async () => {
    await render(<Card accessibilityLabel="Raised card" elevated />);

    const className: string = screen.getByLabelText('Raised card').props.className;

    expect(className).toContain('shadow-md');
    expect(className).not.toContain('shadow-sm');
  });

  it('appends caller className after the base classes', async () => {
    await render(<Card accessibilityLabel="Custom card" className="mx-4" />);

    expect(screen.getByLabelText('Custom card').props.className).toMatch(/ mx-4$/);
  });
});
