import {
  createCustomerNotesClient,
  createCustomerProfileEditClient,
  createCustomerTagsClient,
  readCustomerNotes,
} from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { createCustomerFeaturesAuthority } from '@/customers/customerFeaturesAuthority';
import { CustomerFeaturesSection } from '@/customers/customerFeaturesSection';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';
const TAG = '55555555-5555-4555-8555-555555555555';
const actor = { workspaceId: WORKSPACE, memberId: MEMBER, userId: USER };
const scope = { ...actor, customerId: CUSTOMER, sessionId: 'TEST session' };
const profile = {
  ...actor,
  customerId: CUSTOMER,
  version: 1,
  displayName: 'Old customer',
  locationLabel: 'Old city',
};
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}
function fixture() {
  let current = true;
  let denied = false;
  let writeAllowed = true;
  let holdCookie = false;
  let releaseCookie!: (cookie: string) => void;
  const heldCookie = new Promise<string>((resolve) => {
    releaseCookie = resolve;
  });
  const getCookie = jest.fn(() => (holdCookie ? heldCookie : Promise.resolve('session=TEST')));
  const listeners = new Set<() => void>();
  const access = {
    readStatus: () =>
      denied ? ('denied' as const) : current ? ('ready' as const) : ('unavailable' as const),
    isCurrent: () => current && !denied,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refuse: () => {
      denied = true;
      listeners.forEach((listener) => listener());
    },
  };
  let resolve!: (value: Response) => void;
  const held = new Promise<Response>((done) => {
    resolve = done;
  });
  const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method === 'PATCH') return held;
    if (method === 'POST' && url.pathname.endsWith('/tags')) return held;
    if (url.pathname.endsWith('/profile/actor-bound')) return Response.json(profile);
    if (url.pathname.endsWith('/customer-tags'))
      return Response.json({ actor, items: [{ id: TAG, name: 'VIP' }], nextCursor: null });
    if (url.pathname.endsWith('/tags'))
      return Response.json({
        actor,
        customerId: CUSTOMER,
        customerVersion: 1,
        items: [],
        nextCursor: null,
      });
    if (url.pathname.endsWith('/notes/actor-bound'))
      return Response.json({
        workspaceId: WORKSPACE,
        customerId: CUSTOMER,
        memberId: MEMBER,
        items: [],
        nextCursor: null,
      });
    throw new Error('Unexpected test route');
  });
  const auth = { usesBrowserCookies: false, getCookie };
  const profileClient = createCustomerProfileEditClient('https://example.test', {
    fetch: fetcher,
    auth,
  });
  const tagsClient = createCustomerTagsClient('https://example.test', { fetch: fetcher, auth });
  const notesClient = createCustomerNotesClient('https://example.test', { fetch: fetcher });
  const notes = Object.freeze({ ...scope, client: notesClient });
  const opener = {
    id: 'visit-1',
    profile: Object.freeze({ ...scope, client: profileClient }),
    tags: Object.freeze({ ...scope, client: tagsClient }),
    notes: Object.freeze({
      scope,
      openingId: 'visit-1',
      access,
      read: (
        _scope: typeof scope,
        control: { isCurrent: () => boolean; signal: AbortSignal; cursor?: string }
      ) =>
        readCustomerNotes(
          notesClient,
          notes,
          (value) => value === notes && control.isCurrent(),
          control
        ),
    }),
    authority: createCustomerFeaturesAuthority(access.isCurrent),
    isCurrent: access.isCurrent,
    canWrite: () => access.isCurrent() && writeAllowed,
    onReload: jest.fn(),
  };
  return {
    opener,
    resolve,
    fetcher,
    getCookie,
    holdWriteCookie: () => {
      holdCookie = true;
      getCookie.mockClear();
    },
    revokeWrite: () => {
      writeAllowed = false;
    },
    releaseCookie: () => releaseCookie('session=TEST'),
    retire: () => {
      current = false;
      listeners.forEach((listener) => listener());
    },
  };
}

it('coordinates exact version across profile and tags and requires explicit new opening on mutation', async () => {
  const f = fixture();
  await render(<CustomerFeaturesSection opening={f.opener} />, { wrapper: Wrapper });
  await screen.findByLabelText('Display name');
  expect(screen.getByRole('button', { name: 'Add existing tag VIP' })).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'New name');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  await waitFor(() => expect(f.opener.authority.getSnapshot()).toBe('saving'));
  expect(screen.queryByRole('button', { name: 'Add existing tag VIP' })).toBeNull();
  await act(async () => {
    f.resolve(Response.json({ ...profile, displayName: 'New name', version: 2 }));
  });
  await screen.findByRole('button', { name: 'Reload customer details' });
  expect(screen.queryByLabelText('Display name')).toBeNull();
  expect(f.opener.authority.getSnapshot()).toBe('reload');
  await fireEvent.press(screen.getByRole('button', { name: 'Reload customer details' }));
  expect(f.opener.onReload).toHaveBeenCalledTimes(1);
  expect(f.fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
});

it('a retired exact opening never exposes late successful profile data or releases an unknown save', async () => {
  const f = fixture();
  const view = await render(<CustomerFeaturesSection opening={f.opener} />, { wrapper: Wrapper });
  await screen.findByLabelText('Display name');
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'New name');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  await waitFor(() => expect(f.opener.authority.getSnapshot()).toBe('saving'));
  await act(async () => {
    f.retire();
  });
  await view.unmount();
  expect(f.opener.authority.getSnapshot()).toBe('reload');
  await act(async () => {
    f.resolve(Response.json({ ...profile, displayName: 'New name', version: 2 }));
  });
  expect(f.opener.authority.getSnapshot()).toBe('reload');
  expect(f.opener.onReload).not.toHaveBeenCalled();
});

it('never renders an old customer when a caller accidentally reuses the opening key', async () => {
  const old = fixture();
  const replacement = fixture();
  const rendered = await render(<CustomerFeaturesSection opening={old.opener} />, {
    wrapper: Wrapper,
  });
  await screen.findByLabelText('Display name');
  await rendered.rerender(<CustomerFeaturesSection opening={replacement.opener} />);
  expect(screen.queryByLabelText('Display name')).toBeNull();
  expect(screen.queryByText('VIP')).toBeNull();
  expect(replacement.fetcher).not.toHaveBeenCalled();
  expect(old.opener.authority.getSnapshot()).toBe('retired');
});

it.each(['profile', 'tag'])(
  'rechecks %s write authority after native cookie acquisition, even while read remains current',
  async (kind) => {
    const f = fixture();
    await render(<CustomerFeaturesSection opening={f.opener} />, { wrapper: Wrapper });
    await screen.findByLabelText('Display name');
    if (kind === 'profile') {
      await fireEvent.changeText(screen.getByLabelText('Display name'), 'New name');
      f.holdWriteCookie();
      await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
    } else {
      await fireEvent.press(screen.getByRole('button', { name: 'Add existing tag VIP' }));
      f.holdWriteCookie();
      await fireEvent.press(screen.getByRole('button', { name: 'Confirm add tag' }));
    }
    await waitFor(() => expect(f.getCookie).toHaveBeenCalledTimes(1));
    expect(f.opener.authority.getSnapshot()).toBe('saving');
    f.revokeWrite();
    expect(f.opener.isCurrent()).toBe(true);
    await act(async () => f.releaseCookie());
    await screen.findByRole('button', { name: 'Reload customer details' });
    expect(f.opener.authority.getSnapshot()).toBe('reload');
    expect(
      f.fetcher.mock.calls.filter(([input, init]) => {
        const path =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        return init?.method === 'PATCH' || (init?.method === 'POST' && path.endsWith('/tags'));
      })
    ).toHaveLength(0);
  }
);

it('rechecks a write-only workspace suggestion read after the held native cookie even when the profile stays readable', async () => {
  const f = fixture();
  f.holdWriteCookie();
  await render(<CustomerFeaturesSection opening={f.opener} />, { wrapper: Wrapper });
  await waitFor(() => expect(f.getCookie).toHaveBeenCalled());
  f.revokeWrite();
  expect(f.opener.isCurrent()).toBe(true);
  await act(async () => f.releaseCookie());
  await screen.findByRole('button', { name: 'Reload customer details' });
  expect(
    f.fetcher.mock.calls.some(([input]) => {
      const path =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return path.endsWith('/customer-tags');
    })
  ).toBe(false);
  expect(screen.queryByRole('button', { name: 'Add existing tag VIP' })).toBeNull();
});
