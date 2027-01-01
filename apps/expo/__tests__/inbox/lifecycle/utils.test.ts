import { INBOX_NATIVE_LIFECYCLE_PROVEN } from '@/inbox/lifecycle/constants';
import { getPermissionFingerprint, isInboxLifecycleAvailable } from '@/inbox/lifecycle/utils';

it('keeps native lifecycle unproven by default while web is provable', () => {
  expect(INBOX_NATIVE_LIFECYCLE_PROVEN).toBe(false);
  expect(isInboxLifecycleAvailable('web')).toBe(true);
  expect(isInboxLifecycleAvailable('ios')).toBe(false);
  expect(isInboxLifecycleAvailable('android')).toBe(false);
  expect(isInboxLifecycleAvailable('ios', true)).toBe(true);
});

it('fingerprints a permission set independently of its order and without mutating it', () => {
  const permissions = ['inbox.reply', 'inbox.read'];
  expect(getPermissionFingerprint(permissions)).toBe('inbox.read,inbox.reply');
  expect(permissions).toEqual(['inbox.reply', 'inbox.read']);
});
