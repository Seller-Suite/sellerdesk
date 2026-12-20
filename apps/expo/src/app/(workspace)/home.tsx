import { UserRole } from '@repo/contracts';
import { Button, Screen, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';

import { authClient } from '@/lib/authClient';

/** Overview, at /home: shows the signed-in account and links to its settings. The landing screen is the Unified Inbox. */
export default function OverviewRoute() {
  const { data } = authClient.useSession();
  const router = useRouter();
  const user = data?.user;
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function signOut() {
    setBusy(true);
    setError(false);

    try {
      const result = await authClient.signOut();
      if (result.error) {
        setError(true);
      } else {
        queryClient.clear();
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Text numberOfLines={1} variant="title">
        {data?.user.name}
      </Text>
      <Text selectable numberOfLines={1}>
        {data?.user.email}
      </Text>
      {user?.username ? (
        <Text selectable numberOfLines={1}>
          Username {user.username}
        </Text>
      ) : null}
      {error ? <Text accessibilityRole="alert">Could not sign out. Please try again.</Text> : null}
      <Button
        label="Account settings"
        onPress={() => router.push('/account-settings')}
        variant="secondary"
      />
      {user?.emailVerified && 'role' in user && user.role === UserRole.ADMIN ? (
        <Button label="Manage users" onPress={() => router.push('/admin')} variant="secondary" />
      ) : null}
      <Button label="Sign out" loading={busy} onPress={signOut} />
    </Screen>
  );
}
