import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, type TextInput } from 'react-native';

import { FormField } from '../../src/formField';
import { PasswordInput } from '../../src/passwordInput';

describe('PasswordInput', () => {
  it('takes the FormField label as the accessibilityLabel of the password input', async () => {
    await render(
      <FormField label="Password">
        <PasswordInput testID="password" />
      </FormField>
    );

    expect(screen.getByTestId('password').props.accessibilityLabel).toBe('Password');
    expect(screen.getByRole('button', { name: 'Show password' })).toBeOnTheScreen();
  });

  it('hides the password by default and reveals it on toggle', async () => {
    await render(<PasswordInput accessibilityLabel="Password" />);

    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);

    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));

    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
    expect(screen.getByRole('button', { name: 'Hide password' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Hide password' }));

    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
  });

  it('shows a text Show/Hide toggle when toggleMode is text', async () => {
    await render(<PasswordInput accessibilityLabel="Password" toggleMode="text" />);

    expect(screen.getByText('Show')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));

    expect(screen.getByText('Hide')).toBeOnTheScreen();
  });

  it('reserves 48px of right padding for the icon toggle by default', async () => {
    await render(<PasswordInput accessibilityLabel="Icon mode" />);

    expect(StyleSheet.flatten(screen.getByLabelText('Icon mode').props.style).paddingRight).toBe(
      48
    );
  });

  it('reserves the wider padding for the text toggle mode', async () => {
    await render(<PasswordInput accessibilityLabel="Text mode" toggleMode="text" />);

    expect(StyleSheet.flatten(screen.getByLabelText('Text mode').props.style).paddingRight).toBe(
      72
    );
  });

  it('forwards invalid, editable and layout props to the text field', async () => {
    await render(
      <PasswordInput accessibilityLabel="Locked" className="mt-2" editable={false} invalid />
    );

    const input = screen.getByLabelText('Locked');

    expect(input.props.editable).toBe(false);
    expect(input.props.accessibilityState).toEqual({ disabled: true });
    expect(input.props.className).toContain('border-danger');
    expect(input.props.className).toMatch(/ mt-2$/);
  });

  it('forwards the ref to the underlying text input', async () => {
    const ref = createRef<TextInput>();

    await render(<PasswordInput ref={ref} accessibilityLabel="Ref target" />);

    expect(ref.current).not.toBeNull();
  });
});
