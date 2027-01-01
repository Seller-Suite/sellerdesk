import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { CustomerNotesSection } from '@/customers/customerNotes/customerNotesSection';
import type {
  CustomerNotesAccess,
  CustomerNotesOpening,
  CustomerNotesReader,
  CustomerNotesScope,
} from '@/customers/customerNotes/types';
import type { CustomerNotesPage } from '@repo/contracts';

// Capture the exact callback while keeping the actual panel and native controls rendered.
let mockRetainedNext: (() => void) | undefined;
jest.mock('@/customers/customerNotes/customerNotesPanel', () => {
  const actual = jest.requireActual<typeof import('@/customers/customerNotes/customerNotesPanel')>(
    '@/customers/customerNotes/customerNotesPanel'
  );
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    CustomerNotesPanel: (props: Parameters<typeof actual.CustomerNotesPanel>[0]) => {
      if (props.onNext) mockRetainedNext = props.onNext;
      return React.createElement(actual.CustomerNotesPanel, props);
    },
  };
});

const scope: CustomerNotesScope = {
  workspaceId: '00000000-0000-4000-8000-000000000001',
  customerId: '00000000-0000-4000-8000-000000000002',
  memberId: '00000000-0000-4000-8000-000000000003',
  userId: '00000000-0000-4000-8000-000000000004',
  sessionId: 'synthetic-session',
};
const stamp = '2027-01-01T00:00:00.000Z';

function page(active: CustomerNotesScope, text: string, count = 1): CustomerNotesPage {
  return {
    workspaceId: active.workspaceId,
    customerId: active.customerId,
    memberId: active.memberId,
    items: Array.from({ length: count }, (_, index) => ({
      id: '00000000-0000-4000-8000-' + (100 + index).toString().padStart(12, '0'),
      body: text + index,
      createdAt: stamp,
      updatedAt: stamp,
    })),
    nextCursor: count === 20 ? 'opaque' : null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function access(initial: ReturnType<CustomerNotesAccess['readStatus']> = 'ready') {
  let status = initial;
  const listeners = new Set<() => void>();
  const change = (next: typeof status) => {
    status = next;
    listeners.forEach((listener) => listener());
  };
  const proof: CustomerNotesAccess = {
    readStatus: () => status,
    isCurrent: () => status === 'ready',
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refuse: () => change('denied'),
  };
  return { proof, change };
}
function opening(
  id: string,
  read: CustomerNotesReader,
  proof: CustomerNotesAccess,
  active = scope
): CustomerNotesOpening {
  return Object.freeze({ openingId: id, scope: active, access: proof, read });
}
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

it('refuses absent/unverified proof and presents only a bounded, read-only page', async () => {
  const proof = access('unavailable');
  const first = deferred<CustomerNotesPage>();
  const read = jest
    .fn<ReturnType<CustomerNotesReader>, Parameters<CustomerNotesReader>>()
    .mockReturnValueOnce(first.promise);
  const active = opening('one', read, proof.proof);
  const view = await render(<CustomerNotesSection opening={null} />, { wrapper: Wrapper });
  expect(screen.getByText('Customer notes are unavailable until access is verified.')).toBeTruthy();
  await view.rerender(<CustomerNotesSection opening={active} />);
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    proof.change('ready');
  });
  expect(screen.getByText('Loading customer notes…')).toBeTruthy();
  await act(async () => {
    first.resolve(page(scope, 'TEST-ONLY first ', 20));
  });
  expect(screen.getByText('TEST-ONLY first 0')).toBeTruthy();
  expect(screen.queryByText('Edit')).toBeNull();
  expect(screen.queryByText('Delete')).toBeNull();

  const next = deferred<CustomerNotesPage>();
  read.mockReturnValueOnce(next.promise);
  const previousCallback = mockRetainedNext;
  expect(previousCallback).toBeDefined();
  await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.queryByText('TEST-ONLY first 0')).toBeNull();
  expect(read).toHaveBeenLastCalledWith(scope, expect.objectContaining({ cursor: 'opaque' }));
  await act(async () => {
    next.resolve(page(scope, 'TEST-ONLY second '));
  });
  expect(screen.getByText('TEST-ONLY second 0')).toBeTruthy();
  await act(async () => {
    previousCallback!();
  });
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => {
    proof.change('unavailable');
  });
  expect(screen.queryByText('TEST-ONLY second 0')).toBeNull();
});

it('discards A→B→A retired responses, while late refusal poisons the captured authenticated latch', async () => {
  const proof = access();
  const a1 = deferred<CustomerNotesPage>();
  const b = deferred<CustomerNotesPage>();
  const a2 = deferred<CustomerNotesPage>();
  const read = jest
    .fn<ReturnType<CustomerNotesReader>, Parameters<CustomerNotesReader>>()
    .mockReturnValueOnce(a1.promise)
    .mockReturnValueOnce(b.promise)
    .mockReturnValueOnce(a2.promise);
  const sibling = { ...scope, customerId: '00000000-0000-4000-8000-000000000099' };
  const view = await render(<CustomerNotesSection opening={opening('a1', read, proof.proof)} />, {
    wrapper: Wrapper,
  });
  await view.rerender(<CustomerNotesSection opening={opening('b', read, proof.proof, sibling)} />);
  await view.rerender(<CustomerNotesSection opening={opening('a2', read, proof.proof)} />);
  await act(async () => {
    a1.resolve(page(scope, 'TEST-ONLY retired '));
  });
  expect(screen.queryByText('TEST-ONLY retired 0')).toBeNull();
  await act(async () => {
    a2.resolve(page(scope, 'TEST-ONLY current '));
  });
  expect(screen.getByText('TEST-ONLY current 0')).toBeTruthy();
  await act(async () => {
    b.reject(new ApiError(404, 'unknown_error', 'Request failed'));
  });
  expect(screen.getByText('Customer notes are no longer available for this access.')).toBeTruthy();
  expect(screen.queryByText('TEST-ONLY current 0')).toBeNull();
  expect(screen.queryByText('Try again')).toBeNull();
  expect(read).toHaveBeenCalledTimes(3);
});

it('only retries an ordinary failure on explicit current action and renders an empty page', async () => {
  const proof = access();
  const read = jest
    .fn<ReturnType<CustomerNotesReader>, Parameters<CustomerNotesReader>>()
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce(page(scope, '', 0));
  await render(<CustomerNotesSection opening={opening('one', read, proof.proof)} />, {
    wrapper: Wrapper,
  });
  await waitFor(() => expect(screen.getByText('Customer notes could not be loaded.')).toBeTruthy());
  expect(read).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.getByText('No customer notes yet.')).toBeTruthy());
  expect(read).toHaveBeenCalledTimes(2);
});
