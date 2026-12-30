import { act, renderHook, waitFor } from '@testing-library/react-native';

import type {
  CustomerPickerAccessRefusal,
  CustomerPickerSelection,
} from '../../src/manualOrder/types';
import { useCustomerPicker } from '../../src/manualOrder/useCustomerPicker';
import type { OrderWorkspaceScope } from '../../src/types';

import {
  ASHA,
  OTHER_WORKSPACE_ID,
  PICKER_PERMISSIONS,
  PICKER_WORKSPACE_ID,
  ROHAN,
  buildPickerScope,
  createPickerApi,
  createPickerWrapper,
  requestAt,
  searchError,
  searchResponse,
  type PickerApi,
} from './utils/pickerApi';

const SEARCH_PATH = `/api/workspaces/${PICKER_WORKSPACE_ID}/order-customers/search`;

/** Renders the hook for a scope, with a recorder for the selection changes it announces. */
async function renderPicker(
  api: PickerApi,
  scope: OrderWorkspaceScope = buildPickerScope(),
  guest?: boolean
) {
  const announced: (CustomerPickerSelection | null)[] = [];
  const accessLost: CustomerPickerAccessRefusal[] = [];
  const rendered = await renderHook(
    ({ current, allowGuest }: { current: OrderWorkspaceScope; allowGuest?: boolean }) =>
      useCustomerPicker({
        scope: current,
        allowGuest,
        onSelectionChange: (next) => announced.push(next),
        onAccessLost: (reason) => accessLost.push(reason),
      }),
    { initialProps: { current: scope, allowGuest: guest }, wrapper: createPickerWrapper(api) }
  );
  return { ...rendered, announced, accessLost };
}

type PickerHook = Awaited<ReturnType<typeof renderPicker>>;

/** Types the text and submits it, as the form does on Enter. */
async function submit(hook: PickerHook, text: string) {
  await act(async () => hook.result.current.changeDraft(text));
  await act(async () => hook.result.current.submitSearch());
}

describe('useCustomerPicker requests', () => {
  it('sends nothing on mount or while typing', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);

    await act(async () => hook.result.current.changeDraft('Asha'));

    expect(api.requests).toHaveLength(0);
    expect(hook.result.current.draft).toBe('Asha');
  });

  it('refuses text shorter than three characters without a request', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);

    await submit(hook, 'as');

    expect(api.requests).toHaveLength(0);
    expect(hook.result.current.fieldError).toBe('Enter at least 3 characters to search.');
    expect(hook.result.current.phase.kind).toBe('idle');
  });

  it('sends one private, uncached POST with the trimmed text in the body and nothing in the URL', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);

    await submit(hook, '  Asha ');

    expect(api.requests).toHaveLength(1);
    const request = requestAt(api, 0);
    expect(request.method).toBe('POST');
    expect(request.path).toBe(SEARCH_PATH);
    expect(request.url).toBe(`http://api.test${SEARCH_PATH}`);
    expect(request.body).toEqual({ search: 'Asha' });
    expect(request.cache).toBe('no-store');
    expect(hook.result.current.phase.kind).toBe('loading');

    await act(async () => request.respond(searchResponse([ASHA, ROHAN], true)));

    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    expect(hook.result.current.phase).toMatchObject({ items: [ASHA, ROHAN], hasMore: true });
  });

  it('does not start a second search while one is running', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);

    await submit(hook, 'Asha');
    await act(async () => hook.result.current.submitSearch());

    expect(api.requests).toHaveLength(1);
  });

  it('aborts the search in flight when the text is edited, and drops the late answer', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const hook = await renderPicker(api);

    await submit(hook, 'Asha');
    const first = requestAt(api, 0);
    await act(async () => hook.result.current.changeDraft('Ashok'));

    expect(first.signal?.aborted).toBe(true);
    expect(hook.result.current.phase.kind).toBe('idle');

    await act(async () => first.respond(searchResponse([ASHA])));
    expect(hook.result.current.phase.kind).toBe('idle');
  });

  it('shows only the newest search when an older answer arrives late', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const hook = await renderPicker(api);

    await submit(hook, 'Asha');
    await act(async () => hook.result.current.changeDraft('Rohan'));
    await act(async () => hook.result.current.submitSearch());
    const older = requestAt(api, 0);
    const newer = requestAt(api, 1);

    await act(async () => newer.respond(searchResponse([ROHAN])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    await act(async () => older.respond(searchResponse([ASHA])));

    expect(hook.result.current.phase).toMatchObject({ search: 'Rohan', items: [ROHAN] });
  });

  it('clears the draft and aborts when the search is cleared', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);

    await submit(hook, 'Asha');
    await act(async () => hook.result.current.clearDraft());

    expect(requestAt(api, 0).signal?.aborted).toBe(true);
    expect(hook.result.current.draft).toBe('');
    expect(hook.result.current.phase.kind).toBe('idle');
  });

  it('aborts the search in flight when the picker unmounts', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);

    await submit(hook, 'Asha');
    await hook.unmount();

    expect(requestAt(api, 0).signal?.aborted).toBe(true);
  });

  it('rejects an answer that carries more than the masked fields, showing no result', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);

    await submit(hook, 'Asha');
    await act(async () =>
      requestAt(api, 0).respond(
        searchResponse([{ ...ASHA, phone: '+919800004321' } as unknown as typeof ASHA])
      )
    );

    await waitFor(() => expect(hook.result.current.phase.kind).toBe('failed'));
    expect(hook.result.current.phase).toMatchObject({ failure: 'unknown' });
    expect(JSON.stringify(hook.result.current.phase)).not.toContain('9800004321');
  });
});

describe('useCustomerPicker selection', () => {
  it('selects a customer, drops the results and the text, and announces it', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));

    await act(async () => hook.result.current.selectCustomer(ASHA));

    expect(hook.result.current.selection).toEqual({ kind: 'customer', customer: ASHA });
    expect(hook.result.current.draft).toBe('');
    expect(hook.result.current.phase.kind).toBe('idle');
    expect(hook.announced).toEqual([{ kind: 'customer', customer: ASHA }]);
  });

  it('selects the guest preview only when opted in, aborting any search and clearing it on request', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api, buildPickerScope(), true);
    await submit(hook, 'Asha');

    await act(async () => hook.result.current.selectGuest());
    expect(requestAt(api, 0).signal?.aborted).toBe(true);
    expect(hook.result.current.selection).toEqual({ kind: 'guest' });

    await act(async () => hook.result.current.clearSelection());
    expect(hook.result.current.selection).toBeNull();
    expect(hook.announced).toEqual([{ kind: 'guest' }, null]);
  });
});

describe('guest preview policy', () => {
  it('does not select or cancel a search for a guest by default', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => hook.result.current.selectGuest());
    expect(requestAt(api, 0).signal?.aborted).toBe(false);
    expect(hook.result.current.selection).toBeNull();
    expect(hook.announced).toEqual([]);
  });

  it('clears a guest when preview is disabled without allowing retained actions after reenable', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api, buildPickerScope(), true);
    const old = hook.result.current.selectGuest;
    await act(async () => old());
    await hook.rerender({ current: buildPickerScope(), allowGuest: false });
    expect(hook.result.current.selection).toBeNull();
    await act(async () => old());
    await hook.rerender({ current: buildPickerScope(), allowGuest: true });
    await act(async () => old());
    expect(hook.result.current.selection).toBeNull();
    expect(hook.announced).toEqual([{ kind: 'guest' }, null]);
    await act(async () => hook.result.current.selectGuest());
    expect(hook.result.current.selection).toEqual({ kind: 'guest' });
  });
});

describe('useCustomerPicker imperative action guards', () => {
  it('rejects an item not in the active results and uses the current masked item, not caller data', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await act(async () => hook.result.current.selectCustomer(ASHA));
    expect(hook.result.current.selection).toBeNull();

    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    await act(async () => hook.result.current.selectCustomer(ROHAN));
    expect(hook.result.current.selection).toBeNull();
    expect(hook.announced).toEqual([]);

    await act(async () => hook.result.current.selectCustomer({ ...ASHA, displayName: 'Forged' }));
    expect(hook.result.current.selection).toEqual({ kind: 'customer', customer: ASHA });
    expect(hook.announced).toEqual([{ kind: 'customer', customer: ASHA }]);
  });

  it('cannot select an old results row after editing or replacing the search', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    const old = hook.result.current;

    await act(async () => hook.result.current.changeDraft('Rohan'));
    await act(async () => old.selectCustomer(ASHA));
    expect(hook.result.current.selection).toBeNull();

    await act(async () => hook.result.current.submitSearch());
    await act(async () => requestAt(api, 1).respond(searchResponse([ROHAN])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    await act(async () => old.selectCustomer(ASHA));
    expect(hook.result.current.selection).toBeNull();
    expect(hook.announced).toEqual([]);
  });

  it('ignores every retained action after switching scope and after returning A → B → A', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    const old = hook.result.current;

    const invokeOld = async () =>
      act(async () => {
        old.changeDraft('Old search');
        old.clearDraft();
        old.submitSearch();
        old.retrySearch();
        old.selectCustomer(ASHA);
        old.selectGuest();
        old.clearSelection();
      });

    await hook.rerender({ current: buildPickerScope({ workspaceId: OTHER_WORKSPACE_ID }) });
    await submit(hook, 'Rohan');
    await invokeOld();
    expect(requestAt(api, 1).signal?.aborted).toBe(false);
    expect(hook.result.current.draft).toBe('Rohan');
    expect(hook.result.current.phase.kind).toBe('loading');
    expect(hook.announced).toEqual([]);

    await hook.rerender({ current: buildPickerScope() });
    expect(requestAt(api, 1).signal?.aborted).toBe(true);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 2).respond(searchResponse([ASHA])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    // Even an ID which is now present must not be selected by an old visit's handler.
    await invokeOld();
    await act(async () => requestAt(api, 1).respond(searchResponse([ROHAN])));
    expect(hook.result.current.phase).toMatchObject({ search: 'Asha', items: [ASHA] });
    expect(hook.result.current.selection).toBeNull();
    expect(hook.announced).toEqual([]);
    expect(api.requests).toHaveLength(3);
  });

  it('ignores retained actions after unmount', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    const old = hook.result.current;
    await hook.unmount();
    await act(async () => {
      old.changeDraft('Asha');
      old.submitSearch();
      old.selectGuest();
      old.clearSelection();
    });
    expect(api.requests).toHaveLength(0);
    expect(hook.announced).toEqual([]);
  });
});

describe('useCustomerPicker scope and permission resets', () => {
  it('clears text, results and selection, aborts the request and announces the reset when the workspace changes', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    await act(async () => hook.result.current.selectCustomer(ASHA));
    await submit(hook, 'Rohan');
    const inFlight = requestAt(api, 1);

    await hook.rerender({ current: buildPickerScope({ workspaceId: OTHER_WORKSPACE_ID }) });

    expect(inFlight.signal?.aborted).toBe(true);
    expect(hook.result.current.draft).toBe('');
    expect(hook.result.current.phase.kind).toBe('idle');
    expect(hook.result.current.selection).toBeNull();
    expect(hook.announced).toEqual([{ kind: 'customer', customer: ASHA }, null]);

    await act(async () => inFlight.respond(searchResponse([ROHAN])));
    expect(hook.result.current.phase.kind).toBe('idle');
    expect(hook.result.current.selection).toBeNull();
  });

  it('starts afresh when the user changes', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');

    await hook.rerender({ current: buildPickerScope({ userId: 'user-2' }) });

    expect(requestAt(api, 0).signal?.aborted).toBe(true);
    expect(hook.result.current.draft).toBe('');
  });

  it.each(PICKER_PERMISSIONS)(
    'closes the lookup and sends nothing when %s is lost',
    async (lost) => {
      const api = createPickerApi();
      const hook = await renderPicker(api, buildPickerScope(), true);
      await act(async () => hook.result.current.selectGuest());

      await hook.rerender({
        current: buildPickerScope({
          permissions: PICKER_PERMISSIONS.filter((item) => item !== lost),
        }),
      });
      await submit(hook, 'Asha');

      expect(hook.result.current.accessRefusal).toBe('forbidden');
      expect(hook.result.current.selection).toBeNull();
      expect(hook.announced).toEqual([{ kind: 'guest' }, null]);
      expect(hook.accessLost).toEqual([]);
      expect(api.requests).toHaveLength(0);
    }
  );

  it('sends nothing for an incomplete scope', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api, buildPickerScope({ workspaceId: '' }));

    await submit(hook, 'Asha');

    expect(hook.result.current.accessRefusal).toBe('forbidden');
    expect(api.requests).toHaveLength(0);
  });
});

describe('useCustomerPicker failures', () => {
  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'notFound'],
  ] as const)(
    'treats %i as lost access: no results, no selection, search closed',
    async (status, kind) => {
      const api = createPickerApi();
      const hook = await renderPicker(api);
      await submit(hook, 'Asha');
      await act(async () => requestAt(api, 0).respond(searchResponse([ASHA], true)));
      await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
      await act(async () => hook.result.current.selectCustomer(ASHA));
      await submit(hook, 'Rohan');
      const beforeRefusal = hook.result.current;

      await act(async () => requestAt(api, 1).respond(searchError(status, 'refused')));

      await waitFor(() => expect(hook.result.current.accessRefusal).toBe(kind));
      expect(hook.result.current.selection).toBeNull();
      expect(hook.announced).toEqual([{ kind: 'customer', customer: ASHA }, null]);
      expect(hook.accessLost).toEqual([kind]);
      expect(hook.result.current.canRetry).toBe(false);

      expect(hook.result.current.draft).toBe('');
      expect(hook.result.current.phase).toEqual({ kind: 'failed', failure: kind, search: '' });
      await act(async () => {
        for (const controller of [beforeRefusal, hook.result.current]) {
          controller.changeDraft('Another private search');
          controller.clearDraft();
          controller.submitSearch();
          controller.retrySearch();
          controller.selectCustomer(ASHA);
          controller.selectGuest();
          controller.clearSelection();
        }
      });
      expect(hook.result.current.accessRefusal).toBe(kind);
      expect(hook.result.current.draft).toBe('');
      expect(hook.result.current.selection).toBeNull();
      expect(hook.announced).toEqual([{ kind: 'customer', customer: ASHA }, null]);
      expect(hook.accessLost).toEqual([kind]);
      expect(api.requests).toHaveLength(2);
      expect(JSON.stringify(hook.result.current)).not.toContain(ASHA.displayName);
    }
  );

  it('reopens the lookup after a refusal only when the scope changes', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchError(403, 'forbidden')));
    await waitFor(() => expect(hook.result.current.accessRefusal).toBe('forbidden'));

    await hook.rerender({ current: buildPickerScope({ workspaceId: OTHER_WORKSPACE_ID }) });

    expect(hook.result.current.accessRefusal).toBeNull();
    expect(hook.result.current.phase.kind).toBe('idle');
  });

  it('locks the visit on a real late refusal during refinement, aborts newer work and announces once', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA], true)));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    await act(async () => hook.result.current.selectCustomer(ASHA));
    await submit(hook, 'Ash');
    await submit(hook, 'Ash Rao');
    await submit(hook, 'Asha Rao');
    const late = requestAt(api, 1);
    const second = requestAt(api, 2);
    const newest = requestAt(api, 3);
    await act(async () => late.respond(searchError(403, 'forbidden')));
    await waitFor(() => expect(hook.result.current.accessRefusal).toBe('forbidden'));
    expect(newest.signal?.aborted).toBe(true);
    expect(hook.result.current.selection).toBeNull();
    expect(hook.result.current.draft).toBe('');
    await act(async () => {
      second.respond(searchError(404, 'not_found'));
      newest.respond(searchResponse([ROHAN]));
    });
    expect(hook.accessLost).toEqual(['forbidden']);
    expect(hook.announced).toEqual([{ kind: 'customer', customer: ASHA }, null]);
    expect(hook.result.current.phase).toEqual({ kind: 'failed', search: '', failure: 'forbidden' });
    // Changing preview policy must not reopen a denied scope.
    await hook.rerender({ current: buildPickerScope(), allowGuest: true });
    await act(async () => hook.result.current.selectGuest());
    expect(hook.result.current.accessRefusal).toBe('forbidden');
    expect(hook.accessLost).toEqual(['forbidden']);
  });

  it('ignores a real denial from an older visit after A to B to A, then notifies once for the new visit', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await hook.rerender({ current: buildPickerScope({ workspaceId: OTHER_WORKSPACE_ID }) });
    await hook.rerender({ current: buildPickerScope() });
    await submit(hook, 'Rohan');
    await act(async () => requestAt(api, 0).respond(searchError(401, 'unauthorized')));
    expect(hook.accessLost).toEqual([]);
    expect(hook.result.current.phase.kind).toBe('loading');
    await act(async () => requestAt(api, 1).respond(searchError(404, 'not_found')));
    await waitFor(() => expect(hook.result.current.accessRefusal).toBe('notFound'));
    expect(hook.accessLost).toEqual(['notFound']);
    await hook.rerender({ current: buildPickerScope({ workspaceId: OTHER_WORKSPACE_ID }) });
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 2).respond(searchError(403, 'forbidden')));
    await waitFor(() => expect(hook.result.current.accessRefusal).toBe('forbidden'));
    expect(hook.accessLost).toEqual(['notFound', 'forbidden']);
  });

  it('does not notify access loss for empty results or an ordinary refinement or cancelled response', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([], true)));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    await submit(hook, 'Ash');
    await submit(hook, 'Ash Rao');
    await act(async () => requestAt(api, 1).respond(searchError(500, 'internal')));
    await act(async () => requestAt(api, 2).respond(searchResponse([])));
    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
    expect(hook.accessLost).toEqual([]);
  });

  it('reports 503 as the gate with no results and no retry', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');

    await act(async () => requestAt(api, 0).respond(searchError(503, 'service_unavailable')));

    await waitFor(() => expect(hook.result.current.phase.kind).toBe('failed'));
    expect(hook.result.current.phase).toMatchObject({ failure: 'gate' });
    expect(hook.result.current.canRetry).toBe(false);
    expect(hook.result.current.accessRefusal).toBeNull();
    expect(hook.accessLost).toEqual([]);
    await act(async () => hook.result.current.retrySearch());
    expect(api.requests).toHaveLength(1);
  });

  it('shows a server validation refusal as a field error', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');

    await act(async () => requestAt(api, 0).respond(searchError(422, 'validation_failed')));

    await waitFor(() => expect(hook.result.current.fieldError).not.toBeNull());
    expect(hook.result.current.phase.kind).toBe('idle');
  });

  it('retries a failed transfer with the same text and then shows the results', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');

    await act(async () => requestAt(api, 0).fail(new TypeError('Network request failed')));
    await waitFor(() => expect(hook.result.current.canRetry).toBe(true));
    expect(hook.result.current.phase).toMatchObject({ failure: 'network' });

    await act(async () => hook.result.current.retrySearch());
    expect(api.requests).toHaveLength(2);
    expect(requestAt(api, 1).body).toEqual({ search: 'Asha' });
    await act(async () => requestAt(api, 1).respond(searchResponse([ASHA])));

    await waitFor(() => expect(hook.result.current.phase.kind).toBe('success'));
  });

  it('treats a server error as retryable and never shows the server text', async () => {
    const api = createPickerApi();
    const hook = await renderPicker(api);
    await submit(hook, 'Asha');

    await act(async () => requestAt(api, 0).respond(searchError(500, 'internal')));

    await waitFor(() => expect(hook.result.current.canRetry).toBe(true));
    expect(JSON.stringify(hook.result.current)).not.toContain('Server text');
  });
});
