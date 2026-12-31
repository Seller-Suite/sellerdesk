import { WorkspaceRole } from '@repo/contracts';
import { effectivePermissions } from '../../../src/modules/inboxAssignment/utils';

describe('effectivePermissions', () => {
  it('returns the role permissions that were also claimed', () => {
    expect(effectivePermissions(WorkspaceRole.AGENT, ['inbox.read'])).toEqual(['inbox.read']);
    expect(effectivePermissions(WorkspaceRole.AGENT, ['inbox.read', 'inbox.reply'])).toEqual(
      expect.arrayContaining(['inbox.read', 'inbox.reply'])
    );
  });

  it('never grants a claimed permission the stored role does not hold', () => {
    expect(effectivePermissions(WorkspaceRole.AGENT, ['billing.manage' as never])).toEqual([]);
  });

  it('grants nothing for an empty claim or an unknown stored role', () => {
    expect(effectivePermissions(WorkspaceRole.AGENT, [])).toEqual([]);
    expect(effectivePermissions('viewer', ['inbox.read', 'inbox.reply'])).toEqual([]);
    expect(effectivePermissions(undefined, ['inbox.read'])).toEqual([]);
  });
});
