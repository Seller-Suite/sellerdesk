import type { Permission } from '@repo/contracts';

/** The session actor behind a roster read: the real user, the member it acts as and the permissions the request claimed. */
export type ChannelRosterReader = {
  memberId: string;
  actorUserId: string;
  permissions: Permission[];
};

/** The keyset position of a roster page: the creation time and id of the last channel already returned. */
export type ChannelRosterKey = { t: string; id: string };
