import { createApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  StockAdjustmentDialog,
  type StockAdjustmentDialogProps,
} from '@/inventory/stockAdjustmentDialog/stockAdjustmentDialog';
import { createStockAdjustmentPermissionKey } from '@/inventory/stockAdjustmentDraft';
import { createStockAdjustmentSubmission } from '@/inventory/stockAdjustmentSubmission/stockAdjustmentSubmission';
import type { StockAdjustmentSubmissionContext } from '@/inventory/stockAdjustmentSubmission/types';
import { stockAdjustmentUncertainty } from '@/inventory/stockAdjustmentSubmission/uncertainty';
import { resetUncertaintyDouble } from '../../utils/stockAdjustmentUncertaintyDouble';

jest.mock('@/inventory/stockAdjustmentSubmission/uncertainty', () =>
  jest.requireActual('../../utils/stockAdjustmentUncertaintyDouble').uncertaintyModuleDouble()
);

const scope = {
  userId: 'user',
  sessionId: 'session',
  openId: 'open',
  workspaceId: '00000000-0000-4000-8000-000000000001',
  variantId: '00000000-0000-4000-8000-000000000002',
};
const permissions = ['products.read', 'products.write'];
const permissionKey = createStockAdjustmentPermissionKey(permissions);
const response = {
  adjustment: {
    id: '00000000-0000-4000-8000-000000000003',
    variantId: scope.variantId,
    quantity: -2,
    reason: 'Damaged packing',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  variant: {
    id: scope.variantId,
    productId: '00000000-0000-4000-8000-000000000004',
    label: null,
    sku: null,
    status: 'active',
    stock: { onHand: 8, reserved: 3, available: 5 },
    version: 4,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
};
beforeEach(() => resetUncertaintyDouble(stockAdjustmentUncertainty));
function success(status = 201) {
  return Response.json(response, { status });
}
async function setup(fetchMock = jest.fn().mockImplementation(async () => success())) {
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const context: StockAdjustmentSubmissionContext = {
    client,
    active: true,
    scope,
    permissions,
    capability: { ...scope, permissionKey, enabled: true },
    stock: {
      ...scope,
      permissionKey,
      onHand: 10,
      reserved: 3,
      available: 7,
      version: 3,
      variantLabel: 'TEST-ONLY Blue',
    },
  };
  const props: StockAdjustmentDialogProps = {
    owner: createStockAdjustmentSubmission(),
    context,
    refreshCapability: jest.fn(async (capability) => capability),
    isCapabilityCurrent: jest.fn(() => true),
    onClose: jest.fn(),
    onConfirmed: jest.fn(),
  };
  const wrap = (next: StockAdjustmentDialogProps) => (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <StockAdjustmentDialog {...next} />
    </ThemeModeProvider>
  );
  const view = await render(wrap(props));
  return {
    props,
    context,
    fetchMock,
    view,
    rerender: async (next: Partial<StockAdjustmentDialogProps>) =>
      view.rerender(wrap({ ...props, ...next })),
  };
}
async function typeDraft() {
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentQuantityInput'), '-2');
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentReasonInput'), 'Damaged packing');
}
const submit = () => screen.getByRole('button', { name: 'Adjust stock' });

it('requires explicit valid draft and current capability, sends signed delta then confirms actual response', async () => {
  const { props, fetchMock } = await setup();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(submit()).toBeDisabled();
  await typeDraft();
  expect(submit()).toBeEnabled();
  await fireEvent.press(submit());
  await waitFor(() =>
    expect(props.onConfirmed).toHaveBeenCalledWith({ ...response, replayed: false })
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    quantity: -2,
    reason: 'Damaged packing',
  });
  expect(fetchMock.mock.calls[0][1].cache).toBe('no-store');
  expect(screen.getByText('Stock adjustment confirmed.')).toBeOnTheScreen();
});

it('never sends when the fresh proof is refused, rejects or the capability is no longer current', async () => {
  const { props, fetchMock } = await setup();
  await typeDraft();
  const unverified =
    'Could not verify your current access and stock, so nothing was sent. Try again.';
  jest.mocked(props.refreshCapability).mockResolvedValueOnce(null);
  await fireEvent.press(submit());
  expect(await screen.findByText(unverified)).toBeOnTheScreen();
  jest.mocked(props.refreshCapability).mockRejectedValueOnce(new Error('offline'));
  await fireEvent.press(submit());
  await waitFor(() => expect(props.refreshCapability).toHaveBeenCalledTimes(2));
  expect(await screen.findByText(unverified)).toBeOnTheScreen();
  jest.mocked(props.isCapabilityCurrent).mockReturnValue(false);
  await fireEvent.press(submit());
  await waitFor(() => expect(props.refreshCapability).toHaveBeenCalledTimes(3));
  expect(await screen.findByText(unverified)).toBeOnTheScreen();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(submit()).toBeEnabled();
  expect(
    stockAdjustmentUncertainty.has(
      JSON.stringify([scope.userId, scope.workspaceId, scope.variantId])
    )
  ).toBe(false);
});

it('locks synchronously: a second press in the same tick starts no second proof or write', async () => {
  let release!: (value: unknown) => void;
  const { props, fetchMock } = await setup();
  await typeDraft();
  jest.mocked(props.refreshCapability).mockImplementationOnce(
    (capability) =>
      new Promise((resolve) => {
        release = () => resolve(capability);
      })
  );
  const button = submit();
  // Both presses land before React commits the 'sending' state, so only the synchronous lock can stop the second.
  await act(async () => {
    await Promise.all([fireEvent.press(button), fireEvent.press(button)]);
  });
  expect(props.refreshCapability).toHaveBeenCalledTimes(1);
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => release(undefined));
  await waitFor(() => expect(props.onConfirmed).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('proves again before the explicit retry and keeps the same attempt when that proof fails', async () => {
  const fetchMock = jest
    .fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockImplementationOnce(async () => success(200));
  const { props } = await setup(fetchMock);
  await typeDraft();
  await fireEvent.press(submit());
  const retry = () => screen.getByRole('button', { name: 'Retry same adjustment' });
  await waitFor(() => expect(retry()).toBeOnTheScreen());
  expect(props.refreshCapability).toHaveBeenCalledTimes(1);
  jest.mocked(props.refreshCapability).mockResolvedValueOnce(null);
  await fireEvent.press(retry());
  await waitFor(() => expect(props.refreshCapability).toHaveBeenCalledTimes(2));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(retry()).toBeOnTheScreen();
  await fireEvent.press(retry());
  await waitFor(() =>
    expect(props.onConfirmed).toHaveBeenCalledWith({ ...response, replayed: true })
  );
  expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body);
  expect(new Headers(fetchMock.mock.calls[1][1].headers).get('Idempotency-Key')).toBe(
    new Headers(fetchMock.mock.calls[0][1].headers).get('Idempotency-Key')
  );
});

it('ignores a fresh proof that completes after the dialog closed', async () => {
  let release!: () => void;
  const { props, fetchMock } = await setup();
  await typeDraft();
  jest.mocked(props.refreshCapability).mockImplementationOnce(
    (capability) =>
      new Promise((resolve) => {
        release = () => resolve(capability);
      })
  );
  await fireEvent.press(submit());
  await fireEvent.press(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
  await act(async () => release());
  expect(fetchMock).not.toHaveBeenCalled();
  expect(props.onConfirmed).not.toHaveBeenCalled();
});

it('unknown outcome only permits explicit same-key same-body retry', async () => {
  const fetchMock = jest
    .fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockImplementationOnce(async () => success(200));
  const { props } = await setup(fetchMock);
  await typeDraft();
  await fireEvent.press(submit());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Retry same adjustment' })).toBeOnTheScreen()
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('stockAdjustmentReasonInput')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry same adjustment' }));
  await waitFor(() =>
    expect(props.onConfirmed).toHaveBeenCalledWith({ ...response, replayed: true })
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
  expect(new Headers(fetchMock.mock.calls[0][1].headers).get('Idempotency-Key')).toBe(
    new Headers(fetchMock.mock.calls[1][1].headers).get('Idempotency-Key')
  );
});

it('retires uncertain submission on scope change and ignores stale confirmation', async () => {
  let resolve!: (value: Response) => void;
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      })
  );
  const { props, context, rerender } = await setup(fetchMock);
  await typeDraft();
  await fireEvent.press(submit());
  const next = { ...scope, openId: 'new-open' };
  await rerender({
    context: {
      ...context,
      scope: next,
      capability: { ...next, permissionKey, enabled: true },
      stock: { ...context.stock!, ...next },
    },
  });
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(
    screen.getByText(
      'An earlier adjustment of this variant may have saved. New adjustments stay blocked until that outcome is confirmed; check the movement history.'
    )
  ).toBeOnTheScreen();
  await act(async () => {
    resolve(success());
  });
  expect(props.onConfirmed).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('denies a missing scoped capability and clears draft on previous opening', async () => {
  const { context, fetchMock, rerender } = await setup();
  await typeDraft();
  await rerender({ context: { ...context, capability: undefined } });
  expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects a lower stock version in the same opening even after a remount', async () => {
  const { context, rerender, fetchMock } = await setup();
  await rerender({
    context: { ...context, stock: { ...context.stock!, version: 4, onHand: 11, available: 8 } },
  });
  await rerender({ context });
  expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
