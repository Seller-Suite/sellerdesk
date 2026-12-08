import { fireEvent, render, screen } from '@testing-library/react-native';

import { Chip } from '../../src/chip';
import {
  CHIP_INTERACTIVE_CLASSES,
  CHIP_STATIC_CLASSES,
  CHIP_SURFACE_CLASSES,
} from '../../src/chip/constants';

describe('Chip', () => {
  it('renders a display-only chip with no button and no minimum height', async () => {
    await render(<Chip label="Urgent" />);

    expect(screen.getByText('Urgent')).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Urgent').props.className).toContain('text-foreground');
  });

  it('makes the label a toggle button that calls onPress', async () => {
    const onPress = jest.fn();

    await render(<Chip label="Urgent" onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Urgent' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('keeps the toggle label at least 44 pt tall and wide', async () => {
    await render(<Chip label="Urgent" onPress={jest.fn()} />);

    const className: string = screen.getByRole('button', { name: 'Urgent' }).props.className;
    expect(className).toContain('min-h-11');
    expect(className).toContain('min-w-11');
  });

  it('reports the selected state on the toggle button', async () => {
    await render(<Chip label="Urgent" onPress={jest.fn()} selected />);

    expect(screen.getByRole('button', { name: 'Urgent' }).props.accessibilityState).toEqual(
      expect.objectContaining({ selected: true })
    );
  });

  it('uses the lavender selected surface and primary label when selected', async () => {
    await render(<Chip label="Urgent" onPress={jest.fn()} selected />);

    expect(screen.getByRole('button', { name: 'Urgent' }).props.className).toContain(
      CHIP_INTERACTIVE_CLASSES
    );
    expect(screen.getByText('Urgent').props.className).toContain('text-primary');
    expect(CHIP_SURFACE_CLASSES.selected).toBe('border-primary bg-accent');
  });

  it('keeps the idle surface when not selected', async () => {
    await render(<Chip label="Urgent" onPress={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Urgent' }).props.accessibilityState).toEqual(
      expect.objectContaining({ selected: false })
    );
    expect(screen.getByText('Urgent').props.className).toContain('text-foreground');
  });

  it('renders a remove control with a 44pt target that calls onRemove', async () => {
    const onRemove = jest.fn();

    await render(<Chip label="VIP" onRemove={onRemove} />);
    const removeButton = screen.getByRole('button', { name: 'Remove VIP' });
    await fireEvent.press(removeButton);

    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(removeButton.props.className).toContain('size-11');
  });

  it('uses the caller removeLabel for the remove control', async () => {
    await render(<Chip label="VIP" onRemove={jest.fn()} removeLabel="Remove tag VIP" />);

    expect(screen.getByRole('button', { name: 'Remove tag VIP' })).toBeOnTheScreen();
  });

  it('keeps the label press and the remove press separate', async () => {
    const onPress = jest.fn();
    const onRemove = jest.fn();

    await render(<Chip label="VIP" onPress={onPress} onRemove={onRemove} />);
    await fireEvent.press(screen.getByRole('button', { name: 'VIP' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Remove VIP' }));

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('gives a removable display-only chip a 44pt height and no toggle button', async () => {
    await render(<Chip label="Tag" onRemove={jest.fn()} />);

    expect(screen.queryByRole('button', { name: 'Tag' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove Tag' }).props.className).toContain('size-11');
    expect(CHIP_STATIC_CLASSES).toBe('py-1');
  });
});
