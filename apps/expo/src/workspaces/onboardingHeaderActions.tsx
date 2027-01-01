import { Banner, Box, Button, Icon, IconButton, Text, useThemeMode } from '@repo/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import type { View } from 'react-native';

import type { SignOutPhase } from '@/auth/signOutLifecycle';

import { ONBOARDING_HEADER_COPY } from './constants';
import { NoticeDialog } from './noticeDialog';
import type { OnboardingAccount } from './types';
import { formatOnboardingAccount } from './utils';

type OnboardingHeaderActionsProps = {
  /** Signs the seller out and resolves true on success, so the dialog can show a retry message otherwise. */
  onSignOut: () => Promise<boolean>;
  /** The shared sign-out phase; idle when nothing is in flight or unresolved. */
  signOutPhase?: SignOutPhase;
  /** Who is signed in, proven by the route. Undefined means not confirmed yet, so sign-out is held back. */
  account: OnboardingAccount | undefined;
};

/** Right side of the onboarding header: a round light/dark button and a round account button that opens the sign-out dialog. */
export function OnboardingHeaderActions({
  onSignOut,
  signOutPhase = 'idle',
  account,
}: OnboardingHeaderActionsProps) {
  const { mode, toggleMode } = useThemeMode();
  // The account button takes focus back when its dialog closes.
  const accountButtonRef = useRef<View>(null);
  // An opening owns its confirmation and dismissal. Retire it synchronously, rather than relying on
  // the hidden dialog's next render or on the shared session guard to notice a canceled confirmation.
  const [accountOpening, setAccountOpening] = useState<object | null>(null);
  const liveOpening = useRef<object | null>(null);
  const localFlight = useRef<object | null>(null);
  const renderToken = {};
  const committedRender = useRef<object | null>(null);
  useLayoutEffect(() => {
    committedRender.current = renderToken;
    return () => {
      if (committedRender.current === renderToken) committedRender.current = null;
    };
  });
  useLayoutEffect(
    () => () => {
      liveOpening.current = null;
      localFlight.current = null;
    },
    []
  );
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const isAccountConfirmed = account !== undefined;
  const accountName = formatOnboardingAccount(account);
  const needsCheck = signOutPhase === 'unknown' || signOutPhase === 'confirmed';
  const sharedBusy = signOutPhase === 'sending' || signOutPhase === 'checking';
  // An unknown outcome already has its own message; the failure message shows only once nothing else explains the state.
  const showFailure = signOutFailed && signOutPhase === 'idle';

  /** Opens a new independent confirmation visit. */
  function openAccount() {
    if (committedRender.current !== renderToken || liveOpening.current !== null) return;
    const opening = {};
    liveOpening.current = opening;
    setAccountOpening(opening);
    setSignOutFailed(false);
  }

  /** Closes only this opening; a retained dismissal cannot close the next visit. */
  function closeAccount() {
    if (!accountOpening || liveOpening.current !== accountOpening) return;
    liveOpening.current = null;
    setAccountOpening(null);
    setSignOutFailed(false);
  }

  /** Signs out or checks the outcome only after a current confirmation and one local flight claim. */
  async function signOut() {
    const opening = accountOpening;
    if (
      !opening ||
      liveOpening.current !== opening ||
      committedRender.current !== renderToken ||
      localFlight.current !== null ||
      isSigningOut ||
      sharedBusy ||
      !isAccountConfirmed
    ) {
      return;
    }
    const flight = {};
    localFlight.current = flight;
    setIsSigningOut(true);
    setSignOutFailed(false);
    try {
      const confirmed = await onSignOut();
      if (!confirmed && liveOpening.current === opening) setSignOutFailed(true);
    } catch {
      if (liveOpening.current === opening) setSignOutFailed(true);
    } finally {
      if (localFlight.current === flight) {
        localFlight.current = null;
        if (committedRender.current !== null) setIsSigningOut(false);
      }
    }
  }

  return (
    <Box className="flex-row items-center gap-2">
      <IconButton
        accessibilityLabel={
          mode === 'light'
            ? ONBOARDING_HEADER_COPY.themeToDark
            : ONBOARDING_HEADER_COPY.themeToLight
        }
        className="m-0.5"
        onPress={toggleMode}
        size="sm"
        testID="theme-toggle"
      >
        <Icon icon={mode === 'light' ? 'sun' : 'moon'} size={24} />
      </IconButton>
      <IconButton
        accessibilityLabel={ONBOARDING_HEADER_COPY.account}
        className="m-0.5"
        onPress={openAccount}
        ref={accountButtonRef}
        size="sm"
        testID="account-button"
      >
        <Icon icon="userRound" size={24} />
      </IconButton>
      <NoticeDialog
        details={
          <>
            {isAccountConfirmed ? (
              accountName ? (
                <Text testID="account-dialog-actor" variant="label">
                  {`${ONBOARDING_HEADER_COPY.signedInAs} ${accountName}`}
                </Text>
              ) : null
            ) : (
              <Text accessibilityLiveRegion="polite" className="text-muted-foreground">
                {ONBOARDING_HEADER_COPY.accountUnconfirmed}
              </Text>
            )}
            {sharedBusy ? (
              <Text accessibilityLiveRegion="polite" className="text-muted-foreground">
                {signOutPhase === 'sending'
                  ? ONBOARDING_HEADER_COPY.signingOut
                  : ONBOARDING_HEADER_COPY.checkingStatus}
              </Text>
            ) : null}
          </>
        }
        finalFocusRef={accountButtonRef}
        message={ONBOARDING_HEADER_COPY.signOutMessage}
        onClose={closeAccount}
        testID="account-dialog"
        title={ONBOARDING_HEADER_COPY.signOutTitle}
        visible={accountOpening !== null}
      >
        {signOutPhase === 'unknown' ? (
          <Banner tone="error">{ONBOARDING_HEADER_COPY.signOutUnknown}</Banner>
        ) : showFailure ? (
          <Banner tone="error">{ONBOARDING_HEADER_COPY.signOutFailed}</Banner>
        ) : null}
        <Button
          disabled={!isAccountConfirmed}
          label={
            needsCheck
              ? ONBOARDING_HEADER_COPY.checkStatusAction
              : ONBOARDING_HEADER_COPY.signOutAction
          }
          loading={isSigningOut || sharedBusy}
          onPress={() => void signOut()}
        />
        <Button label={ONBOARDING_HEADER_COPY.cancel} onPress={closeAccount} variant="ghost" />
      </NoticeDialog>
    </Box>
  );
}
