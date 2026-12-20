import { UserRole } from '@repo/contracts';
import { ApiError } from '@repo/api-client';
import { Button, Card, Screen, Text } from '@repo/ui';
import { useState } from 'react';

import { useUsers } from '../hooks/useUsers';

export function AdminUsersScreen({ adminId }: { adminId: string }) {
  const [page, setPage] = useState(1);
  const { data, error, isPending, refetch } = useUsers(adminId, page);
  const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);

  return (
    <Screen>
      {isPending ? <Text>Loading users…</Text> : null}
      {error ? (
        <>
          <Text accessibilityRole="alert">
            {denied ? 'Administrator access required.' : 'Could not load users.'}
          </Text>
          {denied ? null : <Button label="Retry" onPress={() => refetch()} variant="secondary" />}
        </>
      ) : null}
      {data && !error ? (
        <>
          {data.users.length === 0 ? <Text>No users on this page.</Text> : null}
          {data.users.map((user) => (
            <Card key={user.id}>
              <Text numberOfLines={1} variant="label">
                {user.name}
              </Text>
              <Text selectable numberOfLines={1}>
                {user.email}
              </Text>
              <Text>{user.role === UserRole.ADMIN ? 'Admin' : 'User'}</Text>
              <Text>{user.emailVerified ? 'Email verified' : 'Email unverified'}</Text>
            </Card>
          ))}
          {page > 1 ? (
            <Button label="Previous page" onPress={() => setPage(page - 1)} variant="secondary" />
          ) : null}
          {data.hasNextPage ? (
            <Button label="Next page" onPress={() => setPage(page + 1)} variant="secondary" />
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}
