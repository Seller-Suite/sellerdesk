import { Banner, Box, Button, Icon, IconButton, useThemeMode } from '@repo/ui';
import { useRef, useState } from 'react';
import type { View } from 'react-native';

import { ONBOARDING_HEADER_COPY } from './constants';
import { NoticeDialog } from './noticeDialog';

type OnboardingHeaderActionsProps = {
  /** Signs the seller out and resolves true on success, so the dialog can show a retry message otherwise. */
  onSignOut: () => Promise<boolean>;
  signOutPhase?: import('@/auth/signOutLifecycle').SignOutPhase;
};

/** Right side of the onboarding header: a round light/dark button and a round account button that opens the sign-out dialog. */
export function OnboardingHeaderActions({ onSignOut, signOutPhase }: OnboardingHeaderActionsProps) {
  const { mode, toggleMode } = useThemeMode();
  // The account button takes focus back when its dialog closes.
  const accountButtonRef = useRef<View>(null);
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const needsCheck = signOutPhase === 'unknown' || signOutPhase === 'confirmed';
  const sharedBusy = signOutPhase === 'sending' || signOutPhase === 'checking';

  /** Closes the account dialog and clears any earlier failure message. */
  function closeAccount() {
    setIsAccountOpen(false);
    setSignOutFailed(false);
  }

  /** Signs out; a failure keeps the dialog open with a message, and a success leaves it to the route guard to move away. */
  async function signOut() {
    if (isSigningOut || sharedBusy) return;
    setIsSigningOut(true);
    setSignOutFailed(false);
    try {
      const confirmed = await onSignOut();
      if (signOutPhase === undefined) setSignOutFailed(!confirmed);
    } catch {
      if (signOutPhase === undefined) setSignOutFailed(true);
    } finally {
      setIsSigningOut(false);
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
        onPress={() => setIsAccountOpen(true)}
        ref={accountButtonRef}
        size="sm"
        testID="account-button"
      >
        <Icon icon="userRound" size={24} />
      </IconButton>
      <NoticeDialog
        finalFocusRef={accountButtonRef}
        message={ONBOARDING_HEADER_COPY.signOutMessage}
        onClose={closeAccount}
        testID="account-dialog"
        title={ONBOARDING_HEADER_COPY.signOutTitle}
        visible={isAccountOpen}
      >
        {signOutPhase === 'unknown' ? (
          <Banner tone="error">
            Sign-out outcome is unknown. Check sign-out status before trying again.
          </Banner>
        ) : signOutFailed ? (
          <Banner tone="error">{ONBOARDING_HEADER_COPY.signOutFailed}</Banner>
        ) : null}
        <Button
          label={needsCheck ? 'Check sign-out status' : ONBOARDING_HEADER_COPY.signOutAction}
          loading={isSigningOut || sharedBusy}
          onPress={() => void signOut()}
        />
        <Button label={ONBOARDING_HEADER_COPY.cancel} onPress={closeAccount} variant="ghost" />
      </NoticeDialog>
    </Box>
  );
}
