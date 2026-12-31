import { Box, Button, Card, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';

import { authClient } from '@/lib/authClient';

import { OVERVIEW_STRINGS } from '../constants';
import type { OverviewAccount } from '../types';

/** Shows the signed-in account with the flows the Overview always had: account settings, user management for verified admins and sign out. */
export function AccountPanel({ account }: { account: OverviewAccount }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // Signs the person out and clears every cached read; a failure keeps them signed in and says so.
  async function signOut() {
    setBusy(true);
    setFailed(false);

    try {
      const result = await authClient.signOut();
      if (result.error) {
        setFailed(true);
      } else {
        queryClient.clear();
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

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
      {failed ? <Text accessibilityRole="alert">{OVERVIEW_STRINGS.signOutFailed}</Text> : null}
      <Box className="gap-2">
        <Button
          label={OVERVIEW_STRINGS.accountSettings}
          onPress={() => router.push('/account-settings')}
          variant="secondary"
        />
        {account.isAdmin ? (
          <Button
            label={OVERVIEW_STRINGS.manageUsers}
            onPress={() => router.push('/admin')}
            variant="secondary"
          />
        ) : null}
        <Button label={OVERVIEW_STRINGS.signOut} loading={busy} onPress={signOut} />
      </Box>
    </Card>
  );
}
