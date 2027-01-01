// User-facing copy of the conversation assignment sheet; every string it shows lives here so the wording is reviewed in one place.
export const assignmentStrings = {
  title: 'Assign conversation',
  closeLabel: 'Close assignment',
  unassignedTitle: 'Unassigned',
  unassignedSubtitle: 'Nobody is handling this conversation',
  youSuffix: 'You',
  currentBadge: 'Current',
  unavailableTitle: 'Former team member',
  unavailableSubtitle: 'No longer on the team',
  readOnlyNotice: 'You can see who handles this conversation, but you cannot change it.',
  saving: 'Saving assignment…',
  loadFailed: 'We could not load the team. Check your connection and try again.',
  retry: 'Try again',
  conflict: 'Someone just changed this conversation. The list now shows the current assignee.',
  assigneeUnavailable: 'That person is no longer available. The team list has been refreshed.',
  forbidden: 'You do not have permission to change assignments.',
  notFound: 'This conversation is no longer available.',
  accessLost: 'You no longer have access to this conversation’s assignment.',
  responseMismatch:
    'The server answered a different change than the one you sent. The list now shows the current assignee.',
  saveFailed:
    'We could not verify whether the assignment was saved. Review the current assignee before trying again.',
  rowLabel: (title: string, subtitle: string | undefined, selected: boolean) =>
    [title, subtitle, selected ? 'current assignee' : undefined].filter(Boolean).join(', '),
} as const;
