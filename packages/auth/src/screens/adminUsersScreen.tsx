import { UserRole } from '@repo/contracts';
import { Button, Card, Screen, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { ADMIN_USERS_COPY, ADMIN_USERS_QUERY_KEY } from '../constants';
import {
  useAdminReadVisit,
  useCurrentRenderCheck,
  type AdminReadVisit,
} from '../hooks/useAdminReadVisit';
import { useUsers } from '../hooks/useUsers';
import type { AdminReadScope, AdminUsersScreenProps } from '../types';
import { adminReadScopeKey, adminUsersScopeQueryKey } from '../utils';

/** Shows the administrator-only refusal without reading anything. */
function AdminAccessDenied() {
  return (
    <Screen>
      <Text accessibilityRole="alert">{ADMIN_USERS_COPY.denied}</Text>
    </Screen>
  );
}

/** Pages through users while the visit is live; unmounted the moment the server refuses it. */
function AdminUsersList({
  scope,
  visit,
  ready,
}: {
  scope: AdminReadScope;
  visit: AdminReadVisit;
  ready: boolean;
}) {
  const [page, setPage] = useState(1);
  const { data, error, isPending, refetch } = useUsers(scope, page, visit, ready);
  const isCurrentRender = useCurrentRenderCheck(visit);
  // A control works only for the latest render while the session is settled.
  const canAct = () => ready && isCurrentRender();

  if (!ready) {
    return (
      <Screen>
        <Text>Loading users…</Text>
      </Screen>
    );
  }

  return (
    <Screen>
      {isPending ? <Text>Loading users…</Text> : null}
      {error ? (
        <>
          <Text accessibilityRole="alert">{ADMIN_USERS_COPY.failed}</Text>
          <Button
            label="Retry"
            onPress={() => {
              if (canAct()) void refetch();
            }}
            variant="secondary"
          />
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
            <Button
              label="Previous page"
              onPress={() => {
                if (canAct()) setPage((current) => Math.max(1, current - 1));
              }}
              variant="secondary"
            />
          ) : null}
          {data.hasNextPage ? (
            <Button
              label="Next page"
              onPress={() => {
                if (canAct()) setPage((current) => current + 1);
              }}
              variant="secondary"
            />
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

/** Owns one visit: a refusal drops every cached administrator page, tells the host, and replaces the list. */
function AdminUsersVisit({
  scope,
  ready,
  onAccessLost,
}: {
  scope: AdminReadScope;
  ready: boolean;
  onAccessLost?: () => void;
}) {
  const queryClient = useQueryClient();
  const visit = useAdminReadVisit(() => {
    queryClient.removeQueries({ queryKey: ADMIN_USERS_QUERY_KEY });
    onAccessLost?.();
  });
  // While the session is not settled, in-flight reads are cancelled and cached pages dropped, so only a fresh read shows.
  useEffect(() => {
    if (ready) return;
    void queryClient.cancelQueries({ queryKey: ADMIN_USERS_QUERY_KEY });
    queryClient.removeQueries({ queryKey: ADMIN_USERS_QUERY_KEY });
  }, [queryClient, ready]);
  // Leaving the scope (sign-out, role loss, session swap) removes only this scope's cached pages, never a new scope's.
  const [scopeQueryKey] = useState(() => adminUsersScopeQueryKey(scope));
  useEffect(
    () => () => queryClient.removeQueries({ queryKey: scopeQueryKey }),
    [queryClient, scopeQueryKey]
  );
  return visit.refused ? (
    <AdminAccessDenied />
  ) : (
    <AdminUsersList ready={ready} scope={scope} visit={visit} />
  );
}

/** Lists users only for a settled, authorized administrator scope; any other state reads nothing. */
export function AdminUsersScreen({ scope, ready, onAccessLost }: AdminUsersScreenProps) {
  if (!scope) return <AdminAccessDenied />;
  return (
    <AdminUsersVisit
      key={adminReadScopeKey(scope)}
      onAccessLost={onAccessLost}
      ready={ready}
      scope={scope}
    />
  );
}
