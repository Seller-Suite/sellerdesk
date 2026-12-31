import { fireEvent, render, screen } from '@testing-library/react-native';
import { useForm } from 'react-hook-form';

import { SignInEmailPanel } from '../../../src/components/signInEmailPanel/signInEmailPanel';
import type { SignInEmailFormValues, SignInEmailPanelProps } from '../../../src/types';

type Props = Partial<Omit<SignInEmailPanelProps, 'control'>>;

function Panel({ ...props }: Props) {
  const { control, handleSubmit } = useForm<SignInEmailFormValues>({
    defaultValues: { email: '' },
  });
  return (
    <SignInEmailPanel
      control={control}
      isSubmitBlocked={false}
      isSubmitting={false}
      onSelectProvider={jest.fn()}
      onSendCode={handleSubmit(() => undefined)}
      {...props}
    />
  );
}

describe('SignInEmailPanel as a reusable form', () => {
  it('defaults to no autofocus and supports a normal editable email when no ownership callback is supplied', async () => {
    await render(<Panel />);
    const email = screen.getByLabelText('Email address');
    expect(email).toHaveProp('autoFocus', false);
    await fireEvent.changeText(email, 'seller@example.test');
    expect(screen.getByLabelText('Email address')).toHaveProp('value', 'seller@example.test');
  });

  it('does not edit on a refused owner action and offers no enabled submit while blocked', async () => {
    const onEmailEdit = jest.fn(() => false);
    const view = await render(<Panel onEmailEdit={onEmailEdit} />);
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'retired@example.test');
    expect(onEmailEdit).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Email address')).toHaveProp('value', '');
    await view.rerender(<Panel onEmailEdit={onEmailEdit} isSubmitBlocked />);
    expect(screen.getByLabelText('Email address')).toHaveProp('editable', false);
    expect(screen.getByRole('button', { name: 'Send sign-in code' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
  });
});
