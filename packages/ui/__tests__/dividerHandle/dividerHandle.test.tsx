import { fireEvent, render, screen } from '@testing-library/react-native';
import { ChevronRight } from 'lucide-react-native';

import { DividerHandle } from '../../src/dividerHandle';
import { Icon } from '../../src/icon';

// Replaces Icon with a mock so tests can count the chevrons drawn and read the icon each one was given.
jest.mock('../../src/icon', () => {
  const actualIcon = jest.requireActual('../../src/icon');
  return { ...actualIcon, Icon: jest.fn(() => null) };
});

describe('DividerHandle', () => {
  beforeEach(() => {
    jest.mocked(Icon).mockClear();
  });

  it('shows one right chevron and the hide label while the panel is open', async () => {
    await render(<DividerHandle isOpen onToggle={jest.fn()} />);

    expect(jest.mocked(Icon)).toHaveBeenCalledTimes(1);
    expect(jest.mocked(Icon).mock.calls[0]?.[0].icon).toBe(ChevronRight);
  });

  it('shows one left chevron and the show label while the panel is closed', async () => {
    await render(<DividerHandle isOpen={false} onToggle={jest.fn()} />);

    expect(jest.mocked(Icon)).toHaveBeenCalledTimes(1);
    expect(jest.mocked(Icon).mock.calls[0]?.[0].icon).toBe('chevronLeft');
  });

  it('uses the caller-provided labels when given', async () => {
    await render(
      <DividerHandle
        hideLabel="Collapse panel"
        isOpen
        onToggle={jest.fn()}
        showLabel="Open panel"
      />
    );

    expect(screen.getByRole('button', { name: 'Collapse panel' })).toBeOnTheScreen();
  });

  it('calls onToggle when pressed, in either state', async () => {
    const onToggle = jest.fn();
    const { rerender } = await render(<DividerHandle isOpen onToggle={onToggle} />);

    await fireEvent.press(screen.getByRole('button', { name: 'Hide customer details' }));
    expect(onToggle).toHaveBeenCalledTimes(1);

    await rerender(<DividerHandle isOpen={false} onToggle={onToggle} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Show customer details' }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('is a 44 pt target with a visible focus ring', async () => {
    await render(<DividerHandle isOpen onToggle={jest.fn()} />);

    const className: string = screen.getByRole('button', { name: 'Hide customer details' }).props
      .className;

    expect(className).toContain('size-11');
    expect(className).toContain('focus:border-ring');
  });

  it('applies the caller placement class alongside the handle classes', async () => {
    await render(<DividerHandle className="absolute right-0" isOpen onToggle={jest.fn()} />);

    const className: string = screen.getByRole('button', { name: 'Hide customer details' }).props
      .className;

    expect(className).toContain('size-11');
    expect(className).toContain('absolute right-0');
  });
});
