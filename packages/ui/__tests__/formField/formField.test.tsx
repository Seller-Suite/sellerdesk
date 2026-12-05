import { render, screen } from '@testing-library/react-native';

import { Pressable } from '../../src/pressable';
import { Text } from '../../src/text';
import { TextInput } from '../../src/textInput';
import { FormField } from '../../src/formField/formField';

describe('FormField', () => {
  it('announces required on the input and hides the visual asterisk from assistive technology', async () => {
    await render(
      <FormField label="Business name" required>
        <TextInput />
      </FormField>
    );

    const asterisk = screen.getByText('*', { includeHiddenElements: true });
    expect(asterisk).toHaveProp('aria-hidden', true);
    expect(screen.getByLabelText(/^Business name/)).toHaveProp('aria-required', true);
  });

  it('shows no asterisk by default', async () => {
    await render(
      <FormField label="Business name">
        <TextInput />
      </FormField>
    );

    expect(screen.queryByText('*', { includeHiddenElements: true })).toBeNull();
  });

  it('announces validation feedback', async () => {
    await render(
      <FormField error="Enter a valid email" label="Email address">
        <TextInput accessibilityLabel="Email address" invalid />
      </FormField>
    );

    expect(screen.getByText('Email address')).toBeOnTheScreen();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email');
  });

  it('shrinks the error text from lg by default and keeps 14/20 when the body size is requested', async () => {
    const { rerender } = await render(
      <FormField error="Enter a valid email" label="Email address">
        <TextInput />
      </FormField>
    );

    expect(screen.getByRole('alert').props.className).toContain('lg:text-caption');

    await rerender(
      <FormField error="Enter a valid email" errorSize="body" label="Email address">
        <TextInput />
      </FormField>
    );

    expect(screen.getByRole('alert').props.className).not.toContain('lg:text-caption');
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
    expect(input.props.className).toContain('border-destructive');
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

    expect(screen.getByText('At least 8 characters').props.className).toContain(
      'text-muted-foreground'
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.props.accessibilityHint).toBe('At least 8 characters');
    expect(input.props.accessibilityLabel).toBe('Password');
  });

  it('sizes the helper and error text as caption on web and body-compact on native', async () => {
    await render(
      <>
        <FormField hint="At least 8 characters" label="Password">
          <TextInput testID="password" />
        </FormField>
        <FormField error="Enter a valid email" label="Email address">
          <TextInput testID="email" />
        </FormField>
      </>
    );

    expect(screen.getByText('At least 8 characters').props.className).toContain(
      'text-body-compact text-muted-foreground lg:text-caption'
    );
    expect(screen.getByRole('alert').props.className).toContain(
      'text-body-compact text-destructive lg:text-caption'
    );
    expect(screen.getByText('Password').props.className).toContain(
      'font-inter-semibold text-label'
    );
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

  it('keeps the 16px label by default and uses the 14px label when labelVariant is label', async () => {
    await render(
      <>
        <FormField label="Default size">
          <TextInput testID="default-size" />
        </FormField>
        <FormField label="Small size" labelVariant="label">
          <TextInput testID="small-size" />
        </FormField>
      </>
    );

    expect(screen.getByText('Default size').props.className).toContain('text-label-large');
    expect(screen.getByText('Small size').props.className).toContain(
      'font-inter-semibold text-label'
    );
    expect(screen.getByText('Small size').props.className).not.toContain('text-label-large');
  });

  it('places a labelAccessory on the label row and keeps the label linked to the input', async () => {
    await render(
      <FormField
        label="New password"
        labelAccessory={
          <Pressable accessibilityLabel="Show password" accessibilityRole="button">
            <Text>Show</Text>
          </Pressable>
        }
      >
        <TextInput testID="new-password" />
      </FormField>
    );

    const labelId: string = screen.getByText('New password').props.nativeID;

    expect(screen.getByRole('button', { name: 'Show password' })).toBeOnTheScreen();
    expect(screen.getByText('New password').props.className).toContain('flex-1');
    expect(screen.getByTestId('new-password').props.accessibilityLabelledBy).toBe(labelId);
  });
});
