import { AuthLayout } from '../components/authLayout';
import { SuccessState } from '../components/successState';
import type { AccountReadyScreenProps } from '../types';

import { ACCOUNT_READY_COPY, AUTH_SCREEN_CONTENT } from './constants';

// Confirmation after the email is verified, with the one action that leads to the inbox.
export function AccountReadyScreen({ onContinue }: AccountReadyScreenProps) {
  const content = AUTH_SCREEN_CONTENT.accountReady;

  return (
    <AuthLayout geometry="copyPanel" intro={content.intro}>
      <SuccessState
        actionLabel={ACCOUNT_READY_COPY.action}
        body={ACCOUNT_READY_COPY.body}
        heading={ACCOUNT_READY_COPY.heading}
        onAction={onContinue}
        spacing="loose"
      />
    </AuthLayout>
  );
}
