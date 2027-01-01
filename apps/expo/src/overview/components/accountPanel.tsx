import { Box, Button, Card, Text } from '@repo/ui';
import { useRouter } from 'expo-router';

import { useGuardedSignOut } from '@/auth/hooks/useGuardedSignOut';

import { OVERVIEW_STRINGS } from '../constants';
import type { OverviewAccount } from '../types';

/** Shows the signed-in account with the flows the Overview always had: account settings, user management for verified admins and sign out. */
export function AccountPanel({ account }: { account: OverviewAccount }) {
  const router = useRouter();
  const { phase, isLive, signOut, reconcile } = useGuardedSignOut();
  const busy = phase === 'sending' || phase === 'checking';
  const needsCheck = phase === 'unknown' || phase === 'confirmed';
  const act = () => {
    if (!isLive()) return;
    if (needsCheck) void reconcile();
    else void signOut();
  };

  return (
    <Card testID="overview-account">
      <Text accessibilityRole="header" variant="heading">
        {OVERVIEW_STRINGS.accountHeading}
      </Text>
      <Box className="gap-1">
        <Text numberOfLines={1} variant="title">
          {account.name}
        </Text>
        <Text numberOfLines={1} selectable>
          {account.email}
        </Text>
        {account.username ? (
          <Text numberOfLines={1} selectable>
            {`${OVERVIEW_STRINGS.username} ${account.username}`}
          </Text>
        ) : null}
      </Box>
      {phase === 'unknown' ? (
        <Text accessibilityRole="alert">
          Sign-out outcome is unknown. Check sign-out status before trying again.
        </Text>
      ) : null}
      <Box className="gap-2">
        <Button
          label={OVERVIEW_STRINGS.accountSettings}
          onPress={() => {
            if (isLive()) router.push('/account-settings');
          }}
          variant="secondary"
        />
        {account.isAdmin ? (
          <Button
            label={OVERVIEW_STRINGS.manageUsers}
            onPress={() => {
              if (isLive()) router.push('/admin');
            }}
            variant="secondary"
          />
        ) : null}
        <Button
          label={needsCheck ? 'Check sign-out status' : OVERVIEW_STRINGS.signOut}
          loading={busy}
          onPress={act}
        />
      </Box>
    </Card>
  );
}
