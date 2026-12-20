// Layout of the signed-in workspace screens: the shell (header and sidebar, or bottom nav) wraps the stack at the URLs /inbox, /home, /account-settings and /.
export { WorkspaceShell as default } from '@/shell/workspaceShell';

// The Unified Inbox is the landing screen of a workspace, so a deep link to another screen stacks on top of it.
export const unstable_settings = { anchor: 'inbox' };
