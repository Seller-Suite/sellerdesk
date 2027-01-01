import { Button } from '@repo/ui';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { CustomerTagsEditor } from '@/customers/customerTags/customerTagsEditor';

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
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = {
  actor: { workspaceId: uuid(1), memberId: uuid(2), userId: uuid(3) },
  customerId: uuid(4),
  customerVersion: 1,
  visitId: 'visit-1',
  assigned: [{ id: uuid(5), name: 'VIP' }],
  suggestions: [
    { id: uuid(5), name: 'VIP' },
    { id: uuid(6), name: 'Repeat' },
  ],
  assignedHasMore: true,
  suggestionsHasMore: true,
  phase: 'ready' as const,
  canWrite: true,
  isCurrent: () => true,
  onSubmit: jest.fn(),
  onReload: jest.fn(),
  onLoadMoreAssigned: jest.fn(),
  onLoadMoreSuggestions: jest.fn(),
};
beforeEach(() => jest.clearAllMocks());

/** Capture the exact rendered confirmation so stale native callbacks can be tested directly. */
function retainedConfirm(label: string) {
  return jest
    .mocked(Button)
    .mock.calls.filter(([props]) => props.label === label)
    .at(-1)![0].onPress as () => void;
}

it('reviews one normalized new tag and sends exactly once only on explicit confirmation', async () => {
  await render(<CustomerTagsEditor {...base} />);
  await fireEvent.changeText(screen.getByLabelText('Tag name'), '  New  ');
  await fireEvent.press(screen.getByRole('button', { name: 'Review new tag' }));
  expect(screen.getByText('New')).toBeOnTheScreen();
  expect(base.onSubmit).not.toHaveBeenCalled();
  const confirm = retainedConfirm('Confirm add tag');
  await act(() => {
    confirm();
    confirm();
  });
  expect(base.onSubmit).toHaveBeenCalledTimes(1);
  expect(base.onSubmit).toHaveBeenCalledWith({
    kind: 'add',
    label: 'New',
    input: { expectedCustomerVersion: 1, tag: { kind: 'name', name: 'New' } },
  });
});

it('removes only the explicit current association and cancels a previous review', async () => {
  await render(<CustomerTagsEditor {...base} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Remove tag VIP' }));
  const old = retainedConfirm('Confirm remove tag');
  await fireEvent.press(screen.getByRole('button', { name: 'Back to tags' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Add existing tag Repeat' }));
  await act(() => old());
  expect(base.onSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Confirm add tag' }));
  expect(base.onSubmit).toHaveBeenCalledWith({
    kind: 'add',
    label: 'Repeat',
    input: { expectedCustomerVersion: 1, tag: { kind: 'existing', tagId: uuid(6) } },
  });
});

it('blocks retained confirmation when authority disappears and permanently retires an A-B-A visit', async () => {
  let current = true;
  const view = await render(<CustomerTagsEditor {...base} isCurrent={() => current} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Remove tag VIP' }));
  const old = retainedConfirm('Confirm remove tag');
  current = false;
  await act(() => old());
  expect(base.onSubmit).not.toHaveBeenCalled();
  current = true;
  await view.rerender(<CustomerTagsEditor {...base} customerId={uuid(9)} />);
  await view.rerender(<CustomerTagsEditor {...base} />);
  expect(screen.queryByText('VIP')).toBeNull();
  await act(() => old());
  expect(base.onSubmit).not.toHaveBeenCalled();
});

it.each(['conflict', 'uncertain', 'saved'] as const)(
  'shows explicit %s recovery without private stale data or retry',
  async (phase) => {
    await render(<CustomerTagsEditor {...base} phase={phase} />);
    expect(screen.queryByText('VIP')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm add tag' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Reload current tags' }));
    expect(base.onReload).toHaveBeenCalledTimes(1);
    expect(base.onSubmit).not.toHaveBeenCalled();
  }
);

it('keeps read-only assigned tags visible and pages only the current opening', async () => {
  await render(<CustomerTagsEditor {...base} canWrite={false} />);
  expect(screen.getByText('VIP')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Remove tag VIP' })).toBeNull();
  expect(screen.queryByLabelText('Tag name')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'More assigned tags' }));
  expect(base.onLoadMoreAssigned).toHaveBeenCalledTimes(1);
});
