import { fireEvent, render, screen } from '@testing-library/react-native';

import { lightColors } from '@repo/theme';

import { TextInput } from '../../src/textInput/textInput';

describe('TextInput', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('exposes an invalid state to assistive technology', async () => {
    await render(
      <TextInput accessibilityLabel="Email address" invalid placeholder="name@example.com" />
    );

    const input = screen.getByLabelText('Email address');

    expect(input.props.accessibilityState).toEqual({
      disabled: false,
    });
    expect(input.props.accessibilityHint).toBe('Invalid entry');
  });

  it('uses the neutral border and focus classes when valid', async () => {
    await render(<TextInput accessibilityLabel="Name" />);

    const className: string = screen.getByLabelText('Name').props.className;

    expect(className).toContain('min-h-12 rounded-sm border bg-surface px-4 py-3');
    expect(className).toContain('border-border focus:border-focus');
    expect(className).toContain('placeholder:text-muted');
    expect(className).not.toContain('border-danger');
    expect(screen.getByLabelText('Name').props.accessibilityHint).toBeUndefined();
  });

  it('switches to the danger border, keeping it when focused, if invalid', async () => {
    await render(<TextInput accessibilityLabel="Phone" invalid />);

    const className: string = screen.getByLabelText('Phone').props.className;

    expect(className).toContain('border-danger focus:border-danger');
    expect(className).not.toContain('border-border');
  });

  it('dims and disables a non-editable input', async () => {
    await render(<TextInput accessibilityLabel="Locked" editable={false} />);

    const input = screen.getByLabelText('Locked');

    expect(input.props.editable).toBe(false);
    expect(input.props.accessibilityState).toEqual({ disabled: true });
    expect(input.props.className).toContain('opacity-60');
  });

  it('reports value changes through onChangeText', async () => {
    const onChangeText = jest.fn();

    await render(<TextInput accessibilityLabel="Notes" onChangeText={onChangeText} />);
    await fireEvent.changeText(screen.getByLabelText('Notes'), 'Hello');

    expect(onChangeText).toHaveBeenCalledWith('Hello');
  });

  it('uses the caller hint and selection colour when they are given', async () => {
    await render(
      <TextInput
        accessibilityHint="Use your full name"
        accessibilityLabel="Full name"
        invalid
        selectionColor="#000000"
      />
    );

    const input = screen.getByLabelText('Full name');

    expect(input.props.accessibilityHint).toBe('Use your full name');
    expect(input.props.selectionColor).toBe('#000000');
  });

  it('defaults the selection colour to the light primary token', async () => {
    await render(<TextInput accessibilityLabel="Default selection" />);

    expect(screen.getByLabelText('Default selection').props.selectionColor).toBe(
      lightColors.primary
    );
  });

  it('appends caller className after the state classes', async () => {
    await render(<TextInput accessibilityLabel="Styled" className="mt-2" />);

    expect(screen.getByLabelText('Styled').props.className).toMatch(/ mt-2$/);
  });

  it('has no labelledBy reference or default label when used outside a FormField', async () => {
    await render(<TextInput testID="standalone" />);

    const input = screen.getByTestId('standalone');

    expect(input.props.accessibilityLabelledBy).toBeUndefined();
    expect(input.props.accessibilityLabel).toBeUndefined();
  });
});
