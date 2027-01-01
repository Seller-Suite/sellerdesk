import { createCustomerProfileEditClient, type CustomerProfileEditAttempt } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import {
  createCustomerProfileEditSaveGate,
  CustomerProfileEditForm,
} from '@/customers/customerProfileEdit';

const mockSaveHandlers: (() => void)[] = [];
jest.mock('@repo/ui', () => {
  const real = jest.requireActual('@repo/ui');
  return {
    ...real,
    Button: (props: { label: string; onPress?: () => void }) => {
      if (props.label === 'Save customer profile' && props.onPress)
        mockSaveHandlers.push(props.onPress);
      return <real.Button {...props} />;
    },
  };
});
beforeEach(() => {
  mockSaveHandlers.length = 0;
});

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';
const profile = Object.freeze({
  workspaceId: WORKSPACE,
  customerId: CUSTOMER,
  memberId: MEMBER,
  userId: USER,
  version: 1,
  displayName: 'Old name',
  locationLabel: 'Old location',
});

/** The themed editor needs no live app route or data provider. */
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

/** A synthetic transport with exact opening authority supplied by the test host. */
function fixture(fetcher: typeof fetch) {
  const client = createCustomerProfileEditClient('https://example.test', { fetch: fetcher });
  const attempt: CustomerProfileEditAttempt = Object.freeze({
    client,
    workspaceId: WORKSPACE,
    customerId: CUSTOMER,
    memberId: MEMBER,
    expectedVersion: 1,
    userId: USER,
    sessionId: 'session',
  });
  const gate = createCustomerProfileEditSaveGate();
  let current = true;
  const props = {
    profile,
    attempt,
    gate,
    isCurrent: (value: CustomerProfileEditAttempt) => current && value === attempt,
    onSaved: jest.fn(),
    onRefused: jest.fn(),
    onReload: jest.fn(),
  };
  return {
    props,
    retire: () => {
      current = false;
    },
  };
}

/** Hold a response while the host retires or remounts its editor. */
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('validates the draft and sends only one explicit save, then requires a fresh authoritative profile', async () => {
  const held = deferred();
  const fetcher = jest.fn(() => held.promise);
  const { props } = fixture(fetcher);
  await render(<CustomerProfileEditForm {...props} />, { wrapper: Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Display name'), ' ');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getByText('Enter a valid display name and location.')).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'New name');
  const save = mockSaveHandlers.at(-1)!;
  await act(async () => {
    save();
    save();
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  const request = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
  expect(JSON.parse(String(request[1].body))).toEqual({
    expectedMemberId: MEMBER,
    expectedUserId: USER,
    expectedVersion: 1,
    displayName: 'New name',
  });
  await act(async () => {
    held.resolve(Response.json({ ...profile, displayName: 'New name', version: 2 }));
  });
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledTimes(1));
  expect(props.gate.getSnapshot()).toBe('reload');
  await fireEvent.press(screen.getByRole('button', { name: 'Reload customer profile' }));
  expect(props.onReload).toHaveBeenCalledTimes(1);
});

it('preserves text after conflict and never retries with a stale version', async () => {
  const fetcher = jest.fn(async () =>
    Response.json(
      { error: { code: 'customer_version_conflict', message: 'Reload' } },
      { status: 409 }
    )
  );
  const { props } = fixture(fetcher);
  await render(<CustomerProfileEditForm {...props} />, { wrapper: Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Location label'), '');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  expect(await screen.findByText('Customer changed. Reload before editing.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Location label')).toHaveProp('value', '');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(props.gate.getSnapshot()).toBe('reload');
});

it('a retired opening masks fields and a retained save does not dispatch', async () => {
  const fetcher = jest.fn(async () => Response.json({ ...profile, version: 2 }));
  const { props, retire } = fixture(fetcher);
  const rendered = await render(<CustomerProfileEditForm {...props} />, { wrapper: Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'New name');
  const save = mockSaveHandlers.at(-1)!;
  retire();
  await act(async () => {
    save();
  });
  expect(fetcher).not.toHaveBeenCalled();
  await rendered.rerender(<CustomerProfileEditForm {...props} />);
  expect(screen.queryByLabelText('Display name')).toBeNull();
});

it('retirement while saving preserves an unknown gate across remount and latches a real late refusal', async () => {
  const held = deferred();
  const fetcher = jest.fn(() => held.promise);
  const { props } = fixture(fetcher);
  const rendered = await render(<CustomerProfileEditForm {...props} />, { wrapper: Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'New name');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  await rendered.unmount();
  expect(props.gate.getSnapshot()).toBe('reload');
  await render(<CustomerProfileEditForm {...props} />, { wrapper: Wrapper });
  expect(screen.getByRole('button', { name: 'Save customer profile' })).toBeDisabled();
  await act(async () => {
    held.resolve(
      Response.json({ error: { code: 'not_found', message: 'Retired' } }, { status: 404 })
    );
  });
  await waitFor(() => expect(props.onRefused).toHaveBeenCalledTimes(1));
  expect(props.onSaved).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('a replaced opening hides its private draft and cannot publish a successful response', async () => {
  const oldHeld = deferred();
  const nextHeld = deferred();
  const old = fixture(jest.fn(() => oldHeld.promise));
  const next = fixture(jest.fn(() => nextHeld.promise));
  const rendered = await render(<CustomerProfileEditForm {...old.props} />, { wrapper: Wrapper });
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'New name');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  expect(old.props.gate.getSnapshot()).toBe('saving');
  await rendered.rerender(<CustomerProfileEditForm {...next.props} />);
  expect(old.props.gate.getSnapshot()).toBe('reload');
  expect(screen.queryByLabelText('Display name')).toBeNull();
  await rendered.unmount();
  const replacement = await render(<CustomerProfileEditForm {...next.props} />, {
    wrapper: Wrapper,
  });
  expect(screen.getByLabelText('Display name')).toHaveProp('value', 'Old name');
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'Replacement name');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  expect(next.props.gate.getSnapshot()).toBe('saving');
  await act(async () => {
    oldHeld.resolve(Response.json({ ...profile, displayName: 'New name', version: 2 }));
  });
  expect(old.props.onSaved).not.toHaveBeenCalled();
  expect(next.props.gate.getSnapshot()).toBe('saving');
  await replacement.unmount();
  expect(next.props.gate.getSnapshot()).toBe('reload');
  await act(async () => {
    nextHeld.resolve(Response.json({ ...profile, displayName: 'Replacement name', version: 2 }));
  });
  expect(next.props.onSaved).not.toHaveBeenCalled();
});
