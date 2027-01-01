import { createCustomerFeaturesAuthority } from '@/customers/customerFeaturesAuthority';

it('serializes profile/tag edits for one exact revision and requires coherent explicit reload', () => {
  let current = true;
  const gate = createCustomerFeaturesAuthority(() => current);
  const profile = gate.claim();
  expect(profile).not.toBeNull();
  expect(gate.claim()).toBeNull();
  gate.finish(profile!, 'ready');
  const tag = gate.claim();
  expect(tag).not.toBeNull();
  gate.finish(profile!, 'ready');
  expect(gate.getSnapshot()).toBe('saving');
  gate.finish(tag!, 'reload');
  expect(gate.claim()).toBeNull();
  expect(gate.canRead()).toBe(false);
  expect(gate.canReload()).toBe(true);
  current = false;
  expect(gate.canReload()).toBe(false);
});

it('late success cannot release a retired unknown write or latched refusal, even after scope returns', () => {
  let current = true;
  const original = createCustomerFeaturesAuthority(() => current);
  const tag = original.claim()!;
  current = false;
  original.retire();
  current = true;
  original.finish(tag, 'ready');
  expect(original.getSnapshot()).toBe('reload');
  expect(original.claim()).toBeNull();
  original.refuse();
  expect(original.canReload()).toBe(false);
  expect(original.getSnapshot()).toBe('refused');
  const replacement = createCustomerFeaturesAuthority(() => true);
  expect(replacement.claim()).not.toBeNull();
  original.refuse();
  expect(replacement.getSnapshot()).toBe('saving');
});
