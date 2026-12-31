import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState } from 'react';

import {
  RestockReturnForm,
  type RestockConfirmOutcome,
  type RestockReturnFormProps,
  type ReviewedRestock,
} from '../../src/components/restockReturnForm';
import { RESTOCK_FORM_STRINGS } from '../../src/constants';
import { useRestockReturn } from '../../src/hooks/useRestockReturn';
import { createFakeApi, jsonResponse, renderWithApi } from '../utils/fakeApi';
import { NEVER_SENDS_GUARD } from '../utils/restockGuard';
import {
  buildOrderDetail,
  buildOrderItem,
  buildOrderTarget,
  buildReturnPositionLine,
  LINE_ID,
  SECOND_LINE_ID,
} from '../utils/orderFixtures';

const TARGET = buildOrderTarget();
const RETURNED_ORDER = buildOrderDetail({
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  items: [
    buildOrderItem({ lineId: LINE_ID, quantity: 2 }),
    buildOrderItem({ lineId: SECOND_LINE_ID, productName: 'TEST-ONLY Shirt', quantity: 1 }),
  ],
});
const OPEN_LINES = [
  buildReturnPositionLine({ orderItemId: LINE_ID, orderedQuantity: 2, deductedQuantity: 2 }),
  buildReturnPositionLine({ orderItemId: SECOND_LINE_ID, orderedQuantity: 1, deductedQuantity: 1 }),
];

type HarnessProps = Pick<RestockReturnFormProps, 'lines' | 'permitted' | 'locked' | 'generation'>;

/** The one handle a test uses to change the form's inputs after it is mounted. */
const handle: { update: (next: Partial<HarnessProps>) => void } = { update: () => undefined };

/** Renders the form with a controllable record and a recording owner; the form itself never touches the API. */
function Harness({
  initial,
  onConfirm,
}: {
  initial: HarnessProps;
  onConfirm: (reviewed: ReviewedRestock) => Promise<RestockConfirmOutcome>;
}) {
  const [props, setProps] = useState(initial);
  const restock = useRestockReturn(TARGET, NEVER_SENDS_GUARD);
  useEffect(() => {
    handle.update = (next) => setProps((current) => ({ ...current, ...next }));
  }, []);
  return (
    <RestockReturnForm {...props} onConfirm={onConfirm} order={RETURNED_ORDER} restock={restock} />
  );
}

/** Mounts the harness with the given overrides and a confirm that answers as the test says. */
function renderForm(
  overrides: Partial<HarnessProps> = {},
  onConfirm: (reviewed: ReviewedRestock) => Promise<RestockConfirmOutcome> = async () => 'sent'
) {
  const confirm = jest.fn(onConfirm);
  const api = createFakeApi(() => jsonResponse({}));
  const rendered = renderWithApi(
    <Harness
      initial={{
        lines: OPEN_LINES,
        permitted: true,
        locked: false,
        generation: 'g1',
        ...overrides,
      }}
      onConfirm={confirm}
    />,
    api
  );
  return { rendered, confirm, api };
}

/** Types a quantity into a line and moves to the review. */
async function reviewLine(lineId: string, quantity: string) {
  await fireEvent.changeText(screen.getByTestId(`restock-quantity-${lineId}`), quantity);
  await fireEvent.press(screen.getByTestId('restock-submit'));
}

describe('RestockReturnForm', () => {
  it('shows a quantity field per open line and disables the review for a member who may not restock', async () => {
    const { rendered } = renderForm({ permitted: false });
    await rendered;

    expect(screen.getByTestId(`restock-quantity-${LINE_ID}`)).toBeOnTheScreen();
    expect(screen.getByTestId(`restock-quantity-${SECOND_LINE_ID}`)).toBeOnTheScreen();
    expect(screen.getByTestId('restock-submit')).toBeDisabled();
  });

  it('offers only lines with shipped units and no restock, and says so when none are left', async () => {
    const { rendered } = renderForm({
      lines: [
        buildReturnPositionLine({ orderItemId: LINE_ID, restockedQuantity: 1 }),
        buildReturnPositionLine({ orderItemId: SECOND_LINE_ID, deductedQuantity: 0 }),
      ],
    });
    await rendered;

    expect(screen.queryByTestId(`restock-quantity-${LINE_ID}`)).toBeNull();
    expect(screen.queryByTestId('restock-submit')).toBeNull();
    expect(screen.getByText(RESTOCK_FORM_STRINGS.noLinesToRestock)).toBeOnTheScreen();
  });

  it('asks for a quantity, a whole number and one within the shipped amount before it reviews anything', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;

    await fireEvent.press(screen.getByTestId('restock-submit'));
    expect(screen.getByText('Enter a quantity for at least one line.')).toBeOnTheScreen();

    await reviewLine(LINE_ID, '3');
    expect(screen.getByText('Enter a whole number from 1 to 2.')).toBeOnTheScreen();

    await reviewLine(SECOND_LINE_ID, '0.5');
    expect(screen.getByText('Enter a whole number from 1 to 1.')).toBeOnTheScreen();
    expect(screen.queryByTestId('restock-review')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('caps a line by what shipped, not by what was ordered', async () => {
    const { rendered } = renderForm({
      lines: [
        buildReturnPositionLine({ orderItemId: LINE_ID, orderedQuantity: 2, deductedQuantity: 1 }),
      ],
    });
    await rendered;

    await reviewLine(LINE_ID, '2');

    expect(screen.getByText('Enter a whole number from 1 to 1.')).toBeOnTheScreen();
  });

  it('reviews exactly what will be sent and hands nothing to the owner until confirmed', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;

    await reviewLine(LINE_ID, '1');

    expect(screen.getByTestId('restock-review')).toBeOnTheScreen();
    expect(screen.getByText('TEST-ONLY Cotton Kurta: 1')).toBeOnTheScreen();
    expect(screen.getByText(RESTOCK_FORM_STRINGS.confirmBody)).toBeOnTheScreen();
    expect(confirm).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('restock-back'));
    expect(screen.getByTestId(`restock-quantity-${LINE_ID}`)).toBeOnTheScreen();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('hands the owner the reviewed lines with their shipped caps and the generation they were reviewed in', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;

    await reviewLine(LINE_ID, '1');
    await fireEvent.press(screen.getByTestId('restock-confirm'));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith({
      generation: 'g1',
      lines: [{ orderItemId: LINE_ID, quantity: 1, cap: 2 }],
      isLive: expect.any(Function),
    });
    expect(confirm.mock.calls[0]?.[0].isLive()).toBe(true);
  });

  it('confirms once when the button is pressed twice while the verification is still running', async () => {
    let release: (outcome: RestockConfirmOutcome) => void = () => undefined;
    const { rendered, confirm } = renderForm(
      {},
      () => new Promise<RestockConfirmOutcome>((resolve) => (release = resolve))
    );
    await rendered;

    await reviewLine(LINE_ID, '1');
    await fireEvent.press(screen.getByTestId('restock-confirm'));
    await fireEvent.press(screen.getByTestId('restock-confirm'));

    expect(screen.getByTestId('restock-checking')).toBeOnTheScreen();
    expect(screen.getByTestId('restock-confirm')).toBeDisabled();
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => release('sent'));
  });

  it('shows no line, hint, cap or review while the record is locked, and sends nothing', async () => {
    const { rendered, confirm } = renderForm({ locked: true });
    await rendered;

    expect(screen.getByTestId('restock-hidden')).toBeOnTheScreen();
    expect(screen.queryByTestId(`restock-quantity-${LINE_ID}`)).toBeNull();
    expect(screen.queryByTestId('restock-submit')).toBeNull();
    expect(screen.queryByText('Shipped 2')).toBeNull();
    expect(screen.queryByText('Restock: TEST-ONLY Cotton Kurta')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('hides a review while the record is locked and does not send it', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;
    await reviewLine(LINE_ID, '1');
    expect(screen.getByText('TEST-ONLY Cotton Kurta: 1')).toBeOnTheScreen();

    await act(async () => handle.update({ locked: true }));

    expect(screen.queryByTestId('restock-review')).toBeNull();
    expect(screen.queryByText('TEST-ONLY Cotton Kurta: 1')).toBeNull();
    expect(screen.queryByTestId('restock-confirm')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('drops a review whose line cap changed and never confirms it', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;
    await reviewLine(LINE_ID, '2');
    expect(screen.getByTestId('restock-review')).toBeOnTheScreen();

    await act(async () =>
      handle.update({
        lines: [
          buildReturnPositionLine({
            orderItemId: LINE_ID,
            orderedQuantity: 2,
            deductedQuantity: 1,
          }),
          OPEN_LINES[1]!,
        ],
      })
    );

    await waitFor(() => expect(screen.queryByTestId('restock-review')).toBeNull());
    expect(screen.getByText(RESTOCK_FORM_STRINGS.changed)).toBeOnTheScreen();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('drops a review whose line was restocked meanwhile, and one reviewed in another generation', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;
    await reviewLine(LINE_ID, '1');

    await act(async () =>
      handle.update({
        lines: [
          buildReturnPositionLine({ orderItemId: LINE_ID, restockedQuantity: 1 }),
          OPEN_LINES[1]!,
        ],
      })
    );
    await waitFor(() => expect(screen.queryByTestId('restock-review')).toBeNull());

    await reviewLine(SECOND_LINE_ID, '1');
    expect(screen.getByTestId('restock-review')).toBeOnTheScreen();
    await act(async () => handle.update({ generation: 'g2' }));
    await waitFor(() => expect(screen.queryByTestId('restock-review')).toBeNull());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('drops the review, retires its token and says nothing was restocked when the record could not be checked', async () => {
    const { rendered, confirm } = renderForm({}, async () => 'proofFailed');
    await rendered;

    await reviewLine(LINE_ID, '1');
    await fireEvent.press(screen.getByTestId('restock-confirm'));

    await waitFor(() =>
      expect(screen.getByText(RESTOCK_FORM_STRINGS.proofFailed)).toBeOnTheScreen()
    );
    expect(screen.queryByTestId('restock-review')).toBeNull();
    expect(confirm.mock.calls[0]?.[0].isLive()).toBe(false);
  });

  it('drops the review and says nothing was restocked when the fresh record no longer matches it', async () => {
    const { rendered, confirm } = renderForm({}, async () => 'changed');
    await rendered;

    await reviewLine(LINE_ID, '1');
    await fireEvent.press(screen.getByTestId('restock-confirm'));

    await waitFor(() => expect(screen.queryByTestId('restock-review')).toBeNull());
    expect(screen.getByText(RESTOCK_FORM_STRINGS.changed)).toBeOnTheScreen();
    expect(confirm.mock.calls[0]?.[0].isLive()).toBe(false);
  });

  it('retires the review token at once on Back, and a new review gets its own live token', async () => {
    const { rendered, confirm } = renderForm({}, async () => 'retired');
    await rendered;
    await reviewLine(LINE_ID, '1');
    await fireEvent.press(screen.getByTestId('restock-confirm'));
    const firstToken = confirm.mock.calls[0]![0];
    expect(firstToken.isLive()).toBe(true);

    await fireEvent.press(screen.getByTestId('restock-back'));
    expect(firstToken.isLive()).toBe(false);

    await reviewLine(LINE_ID, '2');
    await fireEvent.press(screen.getByTestId('restock-confirm'));
    const secondToken = confirm.mock.calls[1]![0];
    expect(secondToken).not.toBe(firstToken);
    expect(secondToken.isLive()).toBe(true);
    expect(secondToken.lines).toEqual([{ orderItemId: LINE_ID, quantity: 2, cap: 2 }]);
    expect(firstToken.isLive()).toBe(false);
  });

  it('never confirms an old review through a Confirm handler kept from before Back and a new quantity', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;
    await reviewLine(LINE_ID, '1');
    const staleConfirm = screen.getByTestId('restock-confirm');

    await fireEvent.press(screen.getByTestId('restock-back'));
    await reviewLine(LINE_ID, '2');
    await fireEvent.press(staleConfirm);

    expect(confirm).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('restock-confirm'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![0].lines).toEqual([
      { orderItemId: LINE_ID, quantity: 2, cap: 2 },
    ]);
  });

  it('never confirms a review whose cap changed through a Confirm handler kept from before the change', async () => {
    const { rendered, confirm } = renderForm();
    await rendered;
    await reviewLine(LINE_ID, '2');
    const staleConfirm = screen.getByTestId('restock-confirm');

    await act(async () =>
      handle.update({
        lines: [
          buildReturnPositionLine({
            orderItemId: LINE_ID,
            orderedQuantity: 2,
            deductedQuantity: 1,
          }),
          OPEN_LINES[1]!,
        ],
      })
    );
    await fireEvent.press(staleConfirm);

    expect(confirm).not.toHaveBeenCalled();
  });
});
