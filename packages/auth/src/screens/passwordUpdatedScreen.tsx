import { AuthLayout } from '../components/authLayout';
import { SuccessState } from '../components/successState';
import type { PasswordUpdatedScreenProps } from '../types';

import { AUTH_SCREEN_CONTENT, PASSWORD_UPDATED_COPY } from './constants';

// Confirmation after the password is reset, pointing back to sign-in with the new password.
export function PasswordUpdatedScreen({ onBackToSignIn }: PasswordUpdatedScreenProps) {
  const content = AUTH_SCREEN_CONTENT.passwordUpdated;

  return (
    <AuthLayout geometry="copyPanel" intro={content.intro}>
      <SuccessState
        actionLabel={PASSWORD_UPDATED_COPY.action}
        body={PASSWORD_UPDATED_COPY.body}
        footnote={PASSWORD_UPDATED_COPY.footnote}
        heading={PASSWORD_UPDATED_COPY.heading}
        onAction={onBackToSignIn}
        spacing="loose"
      />
    </AuthLayout>
  );
}
