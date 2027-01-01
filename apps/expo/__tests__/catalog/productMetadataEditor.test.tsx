import { Button } from '@repo/ui';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { ProductMetadataEditor } from '@/catalog/productMetadataEdit/productMetadataEditor';

jest.mock('@repo/ui', () => {
  const { Pressable, Text } = jest.requireActual('react-native');
  return {
    Button: jest.fn(
      ({
        label,
        disabled,
        onPress,
      }: {
        label: string;
        disabled?: boolean;
        onPress: () => void;
      }) => (
        <Pressable
          testID={label}
          accessibilityRole="button"
          accessibilityLabel={label}
          disabled={disabled}
          onPress={onPress}
        >
          <Text>{label}</Text>
        </Pressable>
      )
    ),
  };
});

const product = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Old',
  description: 'Description',
  category: 'Category',
  version: 1,
};
const actor = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  memberId: '33333333-3333-4333-8333-333333333333',
  userId: '44444444-4444-4444-8444-444444444444',
};
const base = {
  actor,
  product,
  phase: 'ready' as const,
  isCurrent: () => true,
  onSubmit: jest.fn(),
  onReload: jest.fn(),
  onCancel: jest.fn(),
};

beforeEach(() => jest.clearAllMocks());

it('reviews normalized metadata before one explicit dispatch; no SKU/stock/pricing controls', async () => {
  await render(<ProductMetadataEditor {...base} />);
  await fireEvent.changeText(screen.getByLabelText('Product name'), '  New  ');
  await fireEvent.changeText(screen.getByLabelText('Product description'), '');
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  expect(screen.getByText('Name: New')).toBeTruthy();
  expect(screen.getByText('Description: None')).toBeTruthy();
  expect(base.onSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  expect(base.onSubmit).toHaveBeenCalledTimes(1);
  expect(base.onSubmit).toHaveBeenCalledWith({
    name: 'New',
    description: null,
    category: 'Category',
    expectedMemberId: actor.memberId,
    expectedUserId: actor.userId,
    expectedVersion: 1,
  });
  expect(screen.queryByLabelText('SKU')).toBeNull();
});

it('refuses the confirmation when current authorization disappears', async () => {
  let current = true;
  await render(<ProductMetadataEditor {...base} isCurrent={() => current} />);
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'New');
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  current = false;
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  expect(base.onSubmit).not.toHaveBeenCalled();
});

it.each(['conflict', 'uncertain'] as const)(
  'requires an explicit reload for %s and never retries',
  async (phase) => {
    await render(<ProductMetadataEditor {...base} phase={phase} />);
    expect(screen.queryByRole('button', { name: 'Save details' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Reload current details' }));
    expect(base.onReload).toHaveBeenCalledTimes(1);
    expect(base.onSubmit).not.toHaveBeenCalled();
  }
);

it('rejects a retained callback from a retired review, even for the same product/version', async () => {
  await render(<ProductMetadataEditor {...base} />);
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'A');
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  const old = jest
    .mocked(Button)
    .mock.calls.filter(([props]) => props.label === 'Save details')
    .at(-1)![0].onPress as () => void;
  await fireEvent.press(screen.getByRole('button', { name: 'Back to edit' }));
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'B');
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  await act(() => old());
  expect(base.onSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  expect(base.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ name: 'B' }));
});

it('retires review on a committed non-ready phase and never revives its retained callback', async () => {
  const view = await render(<ProductMetadataEditor {...base} />);
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'A');
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  const old = jest
    .mocked(Button)
    .mock.calls.filter(([props]) => props.label === 'Save details')
    .at(-1)![0].onPress as () => void;
  await view.rerender(<ProductMetadataEditor {...base} phase="refused" />);
  await view.rerender(<ProductMetadataEditor {...base} />);
  expect(screen.queryByRole('button', { name: 'Save details' })).toBeNull();
  await act(() => old());
  expect(base.onSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Save details' }));
  expect(base.onSubmit).toHaveBeenCalledTimes(1);
});

it.each([
  { product: { ...product, id: actor.userId } },
  { product: { ...product, version: product.version + 1 } },
  { actor: { ...actor, workspaceId: product.id } },
  { actor: { ...actor, memberId: product.id } },
  { actor: { ...actor, userId: product.id } },
])('permanently retires the UI and all old review callbacks across A-B-A: %p', async (change) => {
  const view = await render(<ProductMetadataEditor {...base} />);
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'A');
  await fireEvent.press(screen.getByRole('button', { name: 'Review changes' }));
  const old = jest
    .mocked(Button)
    .mock.calls.filter(([props]) => props.label === 'Save details')
    .at(-1)![0].onPress as () => void;
  await view.rerender(<ProductMetadataEditor {...base} {...change} />);
  await view.rerender(<ProductMetadataEditor {...base} />);
  expect(
    screen.getByText('Product editing session ended. Open fresh details to continue.')
  ).toBeTruthy();
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save details' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review changes' })).toBeNull();
  await act(() => old());
  expect(base.onSubmit).not.toHaveBeenCalled();
});
