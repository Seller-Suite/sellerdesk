import { AdminUsersScreen } from '@repo/auth';

import { authClient } from '@/lib/authClient';

export default function AdminRoute() {
  const { data } = authClient.useSession();
  return data ? <AdminUsersScreen adminId={data.user.id} /> : null;
}
