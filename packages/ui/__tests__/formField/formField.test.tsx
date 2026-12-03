import { render, screen } from '@testing-library/react-native';

import { TextInput } from '../../src/textInput';
import { FormField } from '../../src/formField/formField';

describe('FormField', () => {
  it('announces validation feedback', async () => {
    await render(
      <FormField error="Enter a valid email" label="Email address">
        <TextInput accessibilityLabel="Email address" invalid />
      </FormField>
    );

    expect(screen.getByText('Email address')).toBeOnTheScreen();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email');
  });

  it('links the visible label to the input and uses the error as the input hint', async () => {
    await render(
      <FormField error="Enter a valid email" label="Email address">
        <TextInput testID="email" />
      </FormField>
    );

    const labelId: string = screen.getByText('Email address').props.nativeID;
    const input = screen.getByTestId('email');

    expect(labelId).toBeTruthy();
    expect(input.props.accessibilityLabelledBy).toBe(labelId);
    expect(input.props.accessibilityHint).toBe('Enter a valid email');
    expect(input.props.className).toContain('border-danger');
  });

  it('names the input with the visible label as accessibilityLabel for iOS', async () => {
    await render(
      <FormField label="Email address">
        <TextInput testID="email" />
      </FormField>
    );

    // iOS ignores accessibilityLabelledBy, so the label text must be the accessibilityLabel prop itself.
    expect(screen.getByTestId('email').props.accessibilityLabel).toBe('Email address');
  });

  it('keeps a caller accessibilityLabel in place of the visible label', async () => {
    await render(
      <FormField label="Email address">
        <TextInput accessibilityLabel="Work email" testID="email" />
      </FormField>
    );

    const input = screen.getByTestId('email');

    expect(screen.getByLabelText('Work email')).toBe(input);
    expect(input.props.accessibilityLabelledBy).toBeUndefined();
  });

  it('shows the hint as helper text when there is no error', async () => {
    await render(
      <FormField hint="At least 8 characters" label="Password">
        <TextInput testID="password" />
      </FormField>
    );

    const input = screen.getByTestId('password');

    expect(screen.getByText('At least 8 characters').props.className).toContain('text-muted');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.props.accessibilityHint).toBe('At least 8 characters');
    expect(input.props.accessibilityLabel).toBe('Password');
  });

  it('renders only the label when there is no error or hint', async () => {
    await render(
      <FormField label="Plain">
        <TextInput testID="plain" />
      </FormField>
    );

    const input = screen.getByTestId('plain');

    expect(screen.getByText('Plain')).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.props.accessibilityHint).toBeUndefined();
    expect(input.props.accessibilityLabel).toBe('Plain');
  });
});
