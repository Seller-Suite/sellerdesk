import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { CustomerPicker } from '../../src/manualOrder/customerPicker';
import type {
  CustomerPickerAccessRefusal,
  CustomerPickerSelection,
} from '../../src/manualOrder/types';
import type { OrderWorkspaceScope } from '../../src/types';

import {
  ASHA,
  OTHER_WORKSPACE_ID,
  PICKER_PERMISSIONS,
  ROHAN,
  buildPickerScope,
  createPickerApi,
  createPickerWrapper,
  requestAt,
  searchError,
  searchResponse,
  type PickerApi,
} from './utils/pickerApi';

const ID = 'customer-picker';

/** Renders the picker for a scope and returns a way to move it to another scope. */
async function renderPicker(
  api: PickerApi,
  scope: OrderWorkspaceScope = buildPickerScope(),
  guest?: boolean
) {
  const announced: (CustomerPickerSelection | null)[] = [];
  const accessLost: CustomerPickerAccessRefusal[] = [];
  const Wrapper = createPickerWrapper(api);
  const element = (current: OrderWorkspaceScope) => (
    <Wrapper>
      <CustomerPicker
        allowGuest={guest}
        onAccessLost={(reason) => accessLost.push(reason)}
        onSelectionChange={(next) => announced.push(next)}
        scope={current}
      />
    </Wrapper>
  );
  const rendered = await render(element(scope));
  return {
    announced,
    accessLost,
    changeScope: (next: OrderWorkspaceScope) => rendered.rerender(element(next)),
  };
}

/** Types text into the search box and submits it with the keyboard's search key. */
async function searchFor(text: string) {
  await fireEvent.changeText(screen.getByTestId(`${ID}-input`), text);
  await fireEvent(screen.getByTestId(`${ID}-input`), 'submitEditing');
}

describe('CustomerPicker', () => {
  it('starts with the search box, no guest choice, and sends nothing', async () => {
    const api = createPickerApi();

    await renderPicker(api);

    expect(screen.getByTestId(`${ID}-input`)).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-guest`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-results`)).toBeNull();
    expect(api.requests).toHaveLength(0);
  });

  it('does not search while typing and explains a too-short search without a request', async () => {
    const api = createPickerApi();
    await renderPicker(api);

    await fireEvent.changeText(screen.getByTestId(`${ID}-input`), 'asha');
    expect(api.requests).toHaveLength(0);

    await searchFor('as');
    expect(screen.getByText('Enter at least 3 characters to search.')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it('searches on the keyboard key or the button, shows masked rows and a refine hint, and selects one', async () => {
    const api = createPickerApi();
    const { announced } = await renderPicker(api);

    await searchFor('asha');
    expect(screen.getByTestId(`${ID}-loading`)).toBeOnTheScreen();
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA, ROHAN], true)));

    const row = await screen.findByTestId(`${ID}-result-${ASHA.customerId}`);
    expect(row).toHaveAccessibleName('Select Asha Rao, Phone ending 4321');
    expect(screen.getByText('Phone ending 4321')).toBeOnTheScreen();
    expect(screen.getByText('No phone number on file')).toBeOnTheScreen();
    expect(
      screen.getByText('Showing the first 2 matches. Refine your search to narrow the results.')
    ).toBeOnTheScreen();

    await fireEvent.press(row);

    expect(announced).toEqual([{ kind: 'customer', customer: ASHA }]);
    expect(screen.getByTestId(`${ID}-selection`)).toBeOnTheScreen();
    expect(screen.getByText('Asha Rao')).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-results`)).toBeNull();
    expect(screen.getByTestId(`${ID}-input`).props.value).toBe('');
  });

  it('searches from the Search button too', async () => {
    const api = createPickerApi();
    await renderPicker(api);

    await fireEvent.changeText(screen.getByTestId(`${ID}-input`), 'rohan');
    await fireEvent.press(screen.getByTestId(`${ID}-submit`));

    expect(api.requests).toHaveLength(1);
    expect(requestAt(api, 0).body).toEqual({ search: 'rohan' });
  });

  it('shows an empty state without suggesting an unsupported guest order', async () => {
    const api = createPickerApi();
    const { accessLost } = await renderPicker(api);

    await searchFor('zzz');
    await act(async () => requestAt(api, 0).respond(searchResponse([])));

    expect(await screen.findByTestId(`${ID}-empty`)).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-guest`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-refine`)).toBeNull();
    expect(accessLost).toEqual([]);
  });

  it('never shows a raw phone, email or address, even if the server sends one', async () => {
    const api = createPickerApi();
    await renderPicker(api);

    await searchFor('asha');
    await act(async () =>
      requestAt(api, 0).respond(
        searchResponse([
          { ...ASHA, phone: '+919800004321', email: 'asha@example.test' } as unknown as typeof ASHA,
        ])
      )
    );

    expect(await screen.findByTestId(`${ID}-failure`)).toBeOnTheScreen();
    expect(screen.queryByText(/9800004321/)).toBeNull();
    expect(screen.queryByText(/asha@example/)).toBeNull();
    expect(screen.queryByTestId(`${ID}-results`)).toBeNull();
  });

  it('offers an explicitly opted-in local guest preview and a clear action', async () => {
    const api = createPickerApi();
    const { announced } = await renderPicker(api, buildPickerScope(), true);

    await fireEvent.press(screen.getByTestId(`${ID}-guest`));
    expect(
      screen.getByText('Local preview only. Creating an order requires a saved customer.')
    ).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-guest`)).toBeNull();

    await fireEvent.press(screen.getByTestId(`${ID}-selection-clear`));
    expect(screen.queryByTestId(`${ID}-selection`)).toBeNull();
    expect(announced).toEqual([{ kind: 'guest' }, null]);
    expect(api.requests).toHaveLength(0);
  });

  it('clears the results and cancels the request when the search box is cleared', async () => {
    const api = createPickerApi();
    await renderPicker(api);

    await searchFor('asha');
    await fireEvent.press(screen.getByLabelText('Clear customer search'));

    expect(requestAt(api, 0).signal?.aborted).toBe(true);
    expect(screen.queryByTestId(`${ID}-loading`)).toBeNull();
    expect(screen.getByTestId(`${ID}-input`).props.value).toBe('');
  });

  it('offers a retry for a lost connection and then shows the results', async () => {
    const api = createPickerApi();
    await renderPicker(api);

    await searchFor('asha');
    await act(async () => requestAt(api, 0).fail(new TypeError('Network request failed')));
    expect(await screen.findByTestId(`${ID}-failure`)).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId(`${ID}-retry`));
    await act(async () => requestAt(api, 1).respond(searchResponse([ASHA])));

    expect(await screen.findByTestId(`${ID}-result-${ASHA.customerId}`)).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-failure`)).toBeNull();
  });

  it('shows the gate notice for 503 with no results, guest choice or retry', async () => {
    const api = createPickerApi();
    await renderPicker(api);

    await searchFor('asha');
    await act(async () => requestAt(api, 0).respond(searchError(503, 'service_unavailable')));

    expect(await screen.findByText('Customer lookup is not available yet.')).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-retry`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-results`)).toBeNull();
    expect(screen.queryByText('Server text that must never be shown.')).toBeNull();
  });

  it.each([
    [401, 'Your session has ended. Sign in again to look up customers.', 'unauthorized'],
    [403, 'You cannot look up customers in this workspace.', 'forbidden'],
    [404, 'This workspace could not be found. Reopen it and try again.', 'notFound'],
  ] as const)('replaces the whole picker with a refusal on %i', async (status, message, reason) => {
    const api = createPickerApi();
    const { announced, accessLost } = await renderPicker(api);
    await searchFor('asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA], true)));
    await fireEvent.press(await screen.findByTestId(`${ID}-result-${ASHA.customerId}`));
    await searchFor('rohan');
    await act(async () => requestAt(api, 1).respond(searchError(status, 'refused')));

    expect(await screen.findByTestId(`${ID}-refusal`)).toBeOnTheScreen();
    expect(screen.getByText(message)).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-input`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-selection`)).toBeNull();
    expect(screen.queryByText('Server text that must never be shown.')).toBeNull();
    expect(announced).toEqual([{ kind: 'customer', customer: ASHA }, null]);
    expect(accessLost).toEqual([reason]);
    expect(screen.queryByText(ASHA.displayName)).toBeNull();
  });

  it.each(PICKER_PERMISSIONS)('shows a refusal and sends nothing without %s', async (lost) => {
    const api = createPickerApi();
    await renderPicker(
      api,
      buildPickerScope({ permissions: PICKER_PERMISSIONS.filter((item) => item !== lost) })
    );

    expect(screen.getByTestId(`${ID}-refusal`)).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-input`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-guest`)).toBeNull();
    expect(api.requests).toHaveLength(0);
  });

  it('resets text, results and selection, and drops a late answer, when the workspace changes', async () => {
    const api = createPickerApi({ ignoreAbort: true });
    const { announced, changeScope } = await renderPicker(api);
    await searchFor('asha');
    await act(async () => requestAt(api, 0).respond(searchResponse([ASHA])));
    await fireEvent.press(await screen.findByTestId(`${ID}-result-${ASHA.customerId}`));
    await searchFor('rohan');

    await changeScope(buildPickerScope({ workspaceId: OTHER_WORKSPACE_ID }));

    expect(requestAt(api, 1).signal?.aborted).toBe(true);
    expect(screen.getByTestId(`${ID}-input`).props.value).toBe('');
    expect(screen.queryByTestId(`${ID}-selection`)).toBeNull();
    expect(screen.queryByTestId(`${ID}-loading`)).toBeNull();
    expect(announced).toEqual([{ kind: 'customer', customer: ASHA }, null]);

    await act(async () => requestAt(api, 1).respond(searchResponse([ROHAN])));
    await waitFor(() => expect(screen.queryByTestId(`${ID}-results`)).toBeNull());
    expect(screen.queryByText('Rohan Das')).toBeNull();
  });

  it('closes when the role loses a permission after the user began', async () => {
    const api = createPickerApi();
    const { changeScope } = await renderPicker(api, buildPickerScope(), true);
    await fireEvent.press(screen.getByTestId(`${ID}-guest`));

    await changeScope(buildPickerScope({ permissions: ['orders.read', 'orders.create'] }));

    expect(screen.getByTestId(`${ID}-refusal`)).toBeOnTheScreen();
    expect(screen.queryByTestId(`${ID}-selection`)).toBeNull();
  });

  it('gives every control an accessible name', async () => {
    const api = createPickerApi();
    await renderPicker(api);

    expect(screen.getByLabelText('Search customers')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Search' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Preview without a customer' })).toBeNull();
  });
});
