import { fireEvent, render, screen } from '@testing-library/react-native';

import { PasswordField } from '../../../src/components/passwordField';

describe('PasswordField', () => {
  it('hides the password by default and toggles it with the eye control', async () => {
    await render(<PasswordField label="Password" onChangeText={jest.fn()} value="secret-pass" />);

    expect(screen.getByLabelText('Password')).toHaveProp('secureTextEntry', true);
    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password')).toHaveProp('secureTextEntry', false);
    await fireEvent.press(screen.getByRole('button', { name: 'Hide password' }));
    expect(screen.getByLabelText('Password')).toHaveProp('secureTextEntry', true);
  });

  it('offers a text Show control when the text toggle mode is chosen', async () => {
    await render(
      <PasswordField label="New password" onChangeText={jest.fn()} toggleMode="text" value="" />
    );

    expect(screen.getByText('Show')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByText('Hide')).toBeOnTheScreen();
  });

  it('puts the Show/Hide link on the label row and reveals the password from it', async () => {
    await render(
      <PasswordField label="New password" onChangeText={jest.fn()} toggleMode="label" value="" />
    );

    expect(screen.getByText('New password').props.className).not.toContain('text-label-large');
    expect(screen.getAllByRole('button', { name: /password/ })).toHaveLength(1);
    expect(screen.getByLabelText('New password')).toHaveProp('secureTextEntry', true);

    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('New password')).toHaveProp('secureTextEntry', false);
    expect(screen.getByText('Hide')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Hide password' }));
    expect(screen.getByLabelText('New password')).toHaveProp('secureTextEntry', true);
  });

  it('shows its validation error and blocks editing while disabled', async () => {
    await render(
      <PasswordField
        disabled
        error="Enter your password."
        label="Password"
        onChangeText={jest.fn()}
        value=""
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Enter your password.');
    expect(screen.getByLabelText('Password')).toHaveProp('editable', false);
  });
});
