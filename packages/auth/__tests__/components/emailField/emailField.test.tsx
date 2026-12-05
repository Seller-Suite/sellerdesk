import { fireEvent, render, screen } from '@testing-library/react-native';

import { EmailField } from '../../../src/components/emailField';

describe('EmailField', () => {
  it('labels the input, reports changes and shows the error message', async () => {
    const onChangeText = jest.fn();
    await render(
      <EmailField
        error="Enter a valid email address."
        label="Email address"
        onChangeText={onChangeText}
        value=""
      />
    );

    await fireEvent.changeText(screen.getByLabelText('Email address'), 'asha@example.com');
    expect(onChangeText).toHaveBeenCalledWith('asha@example.com');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.');
  });

  it('uses the text keyboard and a username autofill for a sign-in identifier', async () => {
    await render(
      <EmailField
        autoComplete="username"
        disabled
        inputMode="text"
        label="Email or username"
        onChangeText={jest.fn()}
        value="asha_rao"
      />
    );

    const input = screen.getByLabelText('Email or username');
    expect(input).toHaveProp('autoComplete', 'username');
    expect(input).toHaveProp('keyboardType', 'default');
    expect(input).toHaveProp('editable', false);
  });

  it('marks the input invalid when the caller flags it', async () => {
    await render(<EmailField invalid label="Email address" onChangeText={jest.fn()} value="x" />);

    expect(screen.getByLabelText('Email address')).toHaveProp(
      'className',
      expect.stringContaining('border-destructive')
    );
  });

  it('uses the 14px label variant when the caller asks for it', async () => {
    await render(
      <EmailField labelVariant="label" label="Email address" onChangeText={jest.fn()} value="" />
    );

    expect(screen.getByText('Email address')).toHaveProp(
      'className',
      expect.stringContaining('text-label')
    );
    expect(screen.getByText('Email address')).not.toHaveProp(
      'className',
      expect.stringContaining('text-label-large')
    );
  });
});
