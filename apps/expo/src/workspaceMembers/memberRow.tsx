import { WorkspaceRole, type ManagedMember } from '@repo/contracts';
import { Avatar, Box, Button, Card, Text } from '@repo/ui';

import { MEMBERS_COPY, ROLE_LABELS } from './constants';
import { formatJoinedDate } from './utils';

type MemberRowProps = {
  member: ManagedMember;
  disabled: boolean;
  /** False while the server's write gate is off: the row then shows the member and nothing to do. */
  actionsEnabled: boolean;
  /** An explicitly staged role-only screen never exposes removal, self or owner changes. */
  roleOnly?: boolean;
  onChangeRole: (member: ManagedMember, role: WorkspaceRole) => void;
  onRemove: (member: ManagedMember) => void;
};

/** Shows one member (announced as one summary, with the avatar hidden from assistive technology) and only the actions the server says the signed-in member may take on them; the actions wrap on narrow screens. */
export function MemberRow({
  member,
  disabled,
  actionsEnabled,
  roleOnly = false,
  onChangeRole,
  onRemove,
}: MemberRowProps) {
  const assignable = roleOnly
    ? member.isCurrent || member.role === WorkspaceRole.OWNER
      ? []
      : member.assignableRoles.filter((role) => role !== WorkspaceRole.OWNER)
    : member.assignableRoles;
  const removeLabel = member.isCurrent ? MEMBERS_COPY.leave : MEMBERS_COPY.remove;
  // One spoken summary per member, so the name is not read twice (avatar and text) and role and join date stay with it.
  const summaryLabel = `${member.displayName}${member.isCurrent ? `, ${MEMBERS_COPY.you}` : ''}, ${ROLE_LABELS[member.role]}, ${MEMBERS_COPY.joined} ${formatJoinedDate(member.joinedAt)}`;

  return (
    <Card className="gap-3 md:flex-row md:items-center" testID={`member-row-${member.id}`}>
      <Box className="flex-1 flex-row items-center gap-3">
        <Avatar
          accessibilityElementsHidden
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          name={member.displayName}
        />
        <Box accessibilityLabel={summaryLabel} accessible className="flex-1">
          <Text variant="label">
            {member.displayName}
            {member.isCurrent ? ` (${MEMBERS_COPY.you})` : ''}
          </Text>
          <Text className="text-muted-foreground" variant="caption">
            {`${ROLE_LABELS[member.role]} · ${MEMBERS_COPY.joined} ${formatJoinedDate(member.joinedAt)}`}
          </Text>
        </Box>
      </Box>
      <Box className="flex-row flex-wrap gap-2">
        {(actionsEnabled ? assignable : []).map((role) => (
          <Button
            accessibilityLabel={`Make ${member.displayName} ${ROLE_LABELS[role]}`}
            disabled={disabled}
            key={role}
            label={`${MEMBERS_COPY.makeRolePrefix} ${ROLE_LABELS[role]}`}
            onPress={() => onChangeRole(member, role)}
            size="sm"
            variant="secondary"
          />
        ))}
        {actionsEnabled && !roleOnly && member.canRemove ? (
          <Button
            accessibilityLabel={
              member.isCurrent ? removeLabel : `${MEMBERS_COPY.remove} ${member.displayName}`
            }
            disabled={disabled}
            label={removeLabel}
            onPress={() => onRemove(member)}
            size="sm"
            variant="ghost"
          />
        ) : null}
      </Box>
    </Card>
  );
}
