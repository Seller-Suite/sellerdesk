import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';

import {
  ADDRESS_ERROR_MESSAGES,
  FULFILMENT_STRINGS,
  FULFILMENT_TEST_IDS,
} from '../../src/createOrderFulfilment/constants';
import {
  FulfilmentSection,
  type FulfilmentSectionProps,
} from '../../src/createOrderFulfilment/fulfilmentSection';
import type { FulfilmentDraft, FulfilmentScope } from '../../src/createOrderFulfilment/types';
import {
  buildFulfilmentScopeKey,
  createFulfilmentDraft,
  setFulfilmentAddressField,
  validateFulfilmentDraft,
} from '../../src/createOrderFulfilment/utils';

const SCOPE: FulfilmentScope = {
  userId: 'test-user',
  permissions: ['orders.create'],
  draftSessionKey: 'local-visit-1',
  workspaceId: '0b0e1d44-0d64-4e5a-9f6e-2f0c5a8f3a11',
  customerId: '5f1d2c3b-7a8e-4d90-8b6a-1c2d3e4f5a6b',
};
const OTHER_SCOPE: FulfilmentScope = {
  ...SCOPE,
  customerId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
};
const PRIVATE_LINE = '42 Private Test Lane';

let latestDraft: FulfilmentDraft;

type HarnessProps = Partial<Pick<FulfilmentSectionProps, 'showErrors' | 'disabled'>> & {
  scope?: FulfilmentScope;
  initialDraft?: FulfilmentDraft;
};

/** Holds the draft the way a parent screen would, and records the latest value for the assertions. */
function Harness({ scope = SCOPE, initialDraft, ...rest }: HarnessProps) {
  const [draft, setDraft] = useState(initialDraft ?? createFulfilmentDraft(scope));
  /** Stores the change the section reports, and records it for the assertions. */
  function handleDraftChange(next: FulfilmentDraft) {
    latestDraft = next;
    setDraft(next);
  }
  return (
    <FulfilmentSection draft={draft} onDraftChange={handleDraftChange} scope={scope} {...rest} />
  );
}

/** Types text into an address field by its name. */
async function typeInto(field: Parameters<typeof FULFILMENT_TEST_IDS.field>[0], value: string) {
  await fireEvent.changeText(screen.getByTestId(FULFILMENT_TEST_IDS.field(field)), value);
}

describe('FulfilmentSection', () => {
  it('offers the four methods as radios with courier checked, each saying what it needs', async () => {
    await render(<Harness />);

    const radios = screen.getAllByRole('radio');

    expect(radios.map((radio) => radio.props.accessibilityLabel)).toEqual([
      'Courier',
      'Local delivery',
      'Pickup',
      'Counter',
    ]);
    expect(screen.getByLabelText('Courier')).toBeChecked();
    expect(screen.getByLabelText('Pickup')).not.toBeChecked();
    expect(screen.getByLabelText('Pickup').props.accessibilityHint).toBe('No delivery address.');
    expect(screen.getByLabelText('Fulfilment method')).toBeOnTheScreen();
  });

  it('shows the address fields for courier and local delivery', async () => {
    await render(<Harness />);

    for (const field of [
      'recipientName',
      'phone',
      'line1',
      'line2',
      'city',
      'state',
      'postalCode',
      'country',
    ] as const) {
      expect(screen.getByTestId(FULFILMENT_TEST_IDS.field(field))).toBeOnTheScreen();
    }
    expect(screen.queryByTestId(FULFILMENT_TEST_IDS.noAddress)).toBeNull();

    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('local_delivery')));

    expect(screen.getByLabelText('Local delivery')).toBeChecked();
    expect(screen.getByTestId(FULFILMENT_TEST_IDS.addressGroup)).toBeOnTheScreen();
  });

  it.each(['pickup', 'counter'] as const)('shows no address fields for %s', async (method) => {
    await render(<Harness />);

    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method(method)));

    expect(screen.queryByTestId(FULFILMENT_TEST_IDS.addressGroup)).toBeNull();
    expect(screen.queryByTestId(FULFILMENT_TEST_IDS.field('line1'))).toBeNull();
    expect(screen.getByText(FULFILMENT_STRINGS.noAddressNote)).toBeOnTheScreen();
    expect(latestDraft.address).toBeNull();
  });

  it('writes what is typed into the controlled draft, with the country in capitals', async () => {
    await render(<Harness />);

    await typeInto('line1', PRIVATE_LINE);
    await typeInto('country', 'in');

    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.value).toBe(PRIVATE_LINE);
    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('country')).props.value).toBe('IN');
    expect(latestDraft.address?.line1).toBe(PRIVATE_LINE);
  });

  it("turns off autofill so the seller's own address is not offered for the customer", async () => {
    await render(<Harness />);

    const field = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1'));

    expect(field.props.autoComplete).toBe('off');
    expect(field.props.importantForAutofill).toBe('no');
  });

  it('shows an error only after the field has been left, then clears it once fixed', async () => {
    await render(<Harness />);

    expect(screen.queryByText(ADDRESS_ERROR_MESSAGES.required('City'))).toBeNull();

    await fireEvent(screen.getByTestId(FULFILMENT_TEST_IDS.field('city')), 'blur');

    expect(screen.getByText(ADDRESS_ERROR_MESSAGES.required('City'))).toBeOnTheScreen();
    expect(screen.queryByText(ADDRESS_ERROR_MESSAGES.required('State'))).toBeNull();

    await typeInto('city', 'Testville');
    await fireEvent(screen.getByTestId(FULFILMENT_TEST_IDS.field('city')), 'blur');

    expect(screen.queryByText(ADDRESS_ERROR_MESSAGES.required('City'))).toBeNull();
  });

  it('shows every error at once when asked, and never for line 2', async () => {
    await render(<Harness showErrors />);

    expect(screen.getByText(ADDRESS_ERROR_MESSAGES.required('Recipient name'))).toBeOnTheScreen();
    expect(screen.getByText(ADDRESS_ERROR_MESSAGES.required('Recipient phone'))).toBeOnTheScreen();
    expect(screen.getByText(ADDRESS_ERROR_MESSAGES.required('Address line 1'))).toBeOnTheScreen();
    expect(screen.queryByText(ADDRESS_ERROR_MESSAGES.required('Address line 2'))).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(7);
  });

  it('shows a field-specific message for a bad phone, country and PIN', async () => {
    await render(<Harness showErrors />);

    await typeInto('phone', '12345');
    await typeInto('country', 'IN');
    await typeInto('postalCode', '12');

    expect(screen.getByText(ADDRESS_ERROR_MESSAGES.phone)).toBeOnTheScreen();
    expect(screen.getByText(ADDRESS_ERROR_MESSAGES.indiaPostalCode)).toBeOnTheScreen();
  });

  it('discards the address on pickup and brings it back empty on courier', async () => {
    await render(<Harness />);
    await typeInto('line1', PRIVATE_LINE);

    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('pickup')));
    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('courier')));

    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.value).toBe('');
    expect(JSON.stringify(latestDraft)).not.toContain(PRIVATE_LINE);
  });

  it('forgets which fields were visited when the address is discarded', async () => {
    await render(<Harness />);
    await fireEvent(screen.getByTestId(FULFILMENT_TEST_IDS.field('city')), 'blur');

    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('counter')));
    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('courier')));

    expect(screen.queryByText(ADDRESS_ERROR_MESSAGES.required('City'))).toBeNull();
  });

  it('keeps the address when moving between courier and local delivery', async () => {
    await render(<Harness />);
    await typeInto('line1', PRIVATE_LINE);

    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('local_delivery')));

    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.value).toBe(PRIVATE_LINE);
  });

  it('produces a projection a parent can use once the address is complete', async () => {
    await render(<Harness />);
    const typed: [Parameters<typeof FULFILMENT_TEST_IDS.field>[0], string][] = [
      ['recipientName', 'Test Recipient'],
      ['phone', '+910000000000'],
      ['line1', PRIVATE_LINE],
      ['city', 'Testville'],
      ['state', 'Testshire'],
      ['postalCode', '560001'],
      ['country', 'in'],
    ];
    for (const [field, value] of typed) {
      await typeInto(field, value);
    }

    expect(validateFulfilmentDraft(latestDraft, SCOPE)).toMatchObject({
      ok: true,
      value: {
        fulfilmentMethod: 'courier',
        shippingAddress: { line1: PRIVATE_LINE, country: 'IN' },
      },
    });
  });

  it('shows another customer an empty form at once and tells the parent to drop the old address', async () => {
    const onDraftChange = jest.fn();
    const privateDraft = setFulfilmentAddressField(
      createFulfilmentDraft(SCOPE),
      SCOPE,
      'line1',
      PRIVATE_LINE
    );
    const rendered = await render(
      <FulfilmentSection draft={privateDraft} onDraftChange={onDraftChange} scope={SCOPE} />
    );
    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.value).toBe(PRIVATE_LINE);

    await rendered.rerender(
      <FulfilmentSection draft={privateDraft} onDraftChange={onDraftChange} scope={OTHER_SCOPE} />
    );

    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.value).toBe('');
    expect(screen.queryByDisplayValue(PRIVATE_LINE)).toBeNull();
    expect(onDraftChange).toHaveBeenCalledTimes(1);
    expect(onDraftChange).toHaveBeenCalledWith(createFulfilmentDraft(OTHER_SCOPE));
    expect(JSON.stringify(onDraftChange.mock.calls)).not.toContain(PRIVATE_LINE);
  });

  it('drops the address of a changed workspace and keeps the chosen method', async () => {
    const onDraftChange = jest.fn();
    const otherWorkspace: FulfilmentScope = {
      ...SCOPE,
      workspaceId: 'ffffffff-0000-4000-8000-000000000000',
    };
    const draft = setFulfilmentAddressField(
      createFulfilmentDraft(SCOPE, 'local_delivery'),
      SCOPE,
      'line1',
      PRIVATE_LINE
    );

    await render(
      <FulfilmentSection draft={draft} onDraftChange={onDraftChange} scope={otherWorkspace} />
    );

    expect(onDraftChange).toHaveBeenCalledWith(
      createFulfilmentDraft(otherWorkspace, 'local_delivery')
    );
    expect(screen.getByLabelText('Local delivery')).toBeChecked();
  });

  it('never calls the parent when the draft is already in scope', async () => {
    const onDraftChange = jest.fn();

    await render(
      <FulfilmentSection
        draft={createFulfilmentDraft(SCOPE)}
        onDraftChange={onDraftChange}
        scope={SCOPE}
      />
    );

    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it('edits from the current scope, so a stale draft cannot carry its address into an edit', async () => {
    const onDraftChange = jest.fn();
    const privateDraft = setFulfilmentAddressField(
      createFulfilmentDraft(SCOPE),
      SCOPE,
      'line1',
      PRIVATE_LINE
    );
    await render(
      <FulfilmentSection draft={privateDraft} onDraftChange={onDraftChange} scope={OTHER_SCOPE} />
    );
    onDraftChange.mockClear();

    await typeInto('city', 'Testville');

    const [edited] = onDraftChange.mock.calls[0] as [FulfilmentDraft];
    expect(edited.scopeKey).toBe(buildFulfilmentScopeKey(OTHER_SCOPE));
    expect(edited.address?.city).toBe('Testville');
    expect(JSON.stringify(edited)).not.toContain(PRIVATE_LINE);
  });

  it('resets visited fields for a new customer', async () => {
    const { rerender } = await render(<Harness />);
    await fireEvent(screen.getByTestId(FULFILMENT_TEST_IDS.field('city')), 'blur');
    expect(screen.getByText(ADDRESS_ERROR_MESSAGES.required('City'))).toBeOnTheScreen();

    await act(async () => {
      await rerender(
        <Harness initialDraft={createFulfilmentDraft(OTHER_SCOPE)} scope={OTHER_SCOPE} />
      );
    });

    expect(screen.queryByText(ADDRESS_ERROR_MESSAGES.required('City'))).toBeNull();
  });

  it('merges two field callbacks from the same render without dropping either edit', async () => {
    await render(<Harness />);
    const lineChange = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.onChangeText;
    const cityChange = screen.getByTestId(FULFILMENT_TEST_IDS.field('city')).props.onChangeText;
    await act(async () => {
      lineChange(PRIVATE_LINE);
      cityChange('Testville');
    });
    expect(latestDraft.address).toMatchObject({ line1: PRIVATE_LINE, city: 'Testville' });
  });

  it('ignores old address and blur handlers through A to B to A and never restores private text', async () => {
    const { rerender } = await render(<Harness />);
    await typeInto('line1', PRIVATE_LINE);
    const old = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props;
    const oldCity = screen.getByTestId(FULFILMENT_TEST_IDS.field('city')).props;
    await rerender(<Harness scope={OTHER_SCOPE} />);
    await rerender(<Harness scope={SCOPE} />);
    await act(async () => {
      old.onChangeText(PRIVATE_LINE);
      oldCity.onBlur();
    });
    expect(screen.queryByDisplayValue(PRIVATE_LINE)).toBeNull();
    expect(screen.queryByText(ADDRESS_ERROR_MESSAGES.required('City'))).toBeNull();
    expect(latestDraft.address?.line1).toBe('');
  });

  it('ignores a retained address event after a switch to pickup and back', async () => {
    await render(<Harness />);
    await typeInto('line1', PRIVATE_LINE);
    const oldChange = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.onChangeText;
    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('pickup')));
    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('courier')));
    await act(async () => oldChange(PRIVATE_LINE));
    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.value).toBe('');
  });

  it.each([
    { ...SCOPE, userId: 'other-user' },
    { ...SCOPE, permissions: [] },
    { ...SCOPE, draftSessionKey: 'next-open' },
  ])('purges old address on an access or new visit scope change', async (scope) => {
    const { rerender } = await render(<Harness />);
    await typeInto('line1', PRIVATE_LINE);
    const oldChange = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.onChangeText;
    await rerender(<Harness scope={scope} />);
    await act(async () => oldChange(PRIVATE_LINE));
    expect(screen.queryByDisplayValue(PRIVATE_LINE)).toBeNull();
    expect(JSON.stringify(latestDraft)).not.toContain(PRIVATE_LINE);
  });

  it('rejects retained callbacks while disabled and after unlocking', async () => {
    const { rerender } = await render(<Harness />);
    const oldChange = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.onChangeText;
    await rerender(<Harness disabled />);
    const lockedChange = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.onChangeText;
    await act(async () => {
      oldChange(PRIVATE_LINE);
      lockedChange(PRIVATE_LINE);
    });
    await rerender(<Harness />);
    await act(async () => oldChange(PRIVATE_LINE));
    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.value).toBe('');
  });

  it('rejects retained handlers after unmount', async () => {
    const onDraftChange = jest.fn();
    const { unmount } = await render(
      <FulfilmentSection
        draft={createFulfilmentDraft(SCOPE)}
        scope={SCOPE}
        onDraftChange={onDraftChange}
      />
    );
    const oldChange = screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.onChangeText;
    await unmount();
    await act(async () => oldChange(PRIVATE_LINE));
    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it('disables the method radios and every field while locked', async () => {
    await render(<Harness disabled />);

    expect(screen.getByLabelText('Pickup')).toBeDisabled();
    expect(screen.getByTestId(FULFILMENT_TEST_IDS.field('line1')).props.editable).toBe(false);

    await fireEvent.press(screen.getByTestId(FULFILMENT_TEST_IDS.method('pickup')));

    expect(screen.getByLabelText('Courier')).toBeChecked();
  });
});
