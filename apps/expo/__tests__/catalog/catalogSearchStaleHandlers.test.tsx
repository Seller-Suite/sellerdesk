import { Button, TextInput, ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';

import { CatalogSearch } from '@/catalog/catalogResults';

// Record the real callbacks the search hands to its controls so retained ones can be replayed.
jest.mock('@repo/ui', () => {
  const ui = jest.requireActual('@repo/ui');
  return { ...ui, Button: jest.fn(ui.Button), TextInput: jest.fn(ui.TextInput) };
});

const LABEL = 'Search products or SKU';
const onSearch = jest.fn();

/** Mirrors the screen: the applied search lives in the parent and is fed back to the control. */
function Host() {
  const [search, setSearch] = useState('');
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <CatalogSearch
        label={LABEL}
        search={search}
        onSearch={(value) => {
          onSearch(value);
          setSearch(value);
        }}
      />
    </ThemeModeProvider>
  );
}

/** Props of the most recently rendered input. */
const inputProps = () => jest.mocked(TextInput).mock.calls.at(-1)![0];
/** Submit handler of the most recently rendered input, typed as the zero-argument call a key press makes. */
const submitHandler = () => inputProps().onSubmitEditing as () => void;
/** Press handler of the most recently rendered button with this label. */
const buttonPress = (label: string) =>
  jest
    .mocked(Button)
    .mock.calls.filter(([props]) => props.label === label)
    .at(-1)![0].onPress as () => void;
const value = () => screen.getByLabelText(LABEL).props.value;
/** Runs the callbacks inside one batch, so no re-render can happen between them. */
const together = (...steps: (() => void)[]) =>
  act(async () => {
    steps.forEach((step) => step());
  });

beforeEach(() => {
  jest.clearAllMocks();
});

describe('retained search callbacks', () => {
  it('drops a submit retained from draft A after typing B, even before the re-render', async () => {
    await render(<Host />);
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'A');
    const submitA = submitHandler();
    const searchA = buttonPress('Search');
    await together(
      () => inputProps().onChangeText!('B'),
      () => submitA(),
      () => searchA()
    );
    expect(onSearch).not.toHaveBeenCalled();
    // After the re-render the old callbacks are still retired and the new one acts on B.
    await act(async () => submitA());
    await act(async () => searchA());
    expect(onSearch).not.toHaveBeenCalled();
    await act(async () => submitHandler()());
    expect(onSearch.mock.calls).toEqual([['B']]);
  });

  it('drops a retained submit after the draft gains a NUL, before and after re-render', async () => {
    await render(<Host />);
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'A');
    const submitA = submitHandler();
    const searchA = buttonPress('Search');
    await together(
      () => inputProps().onChangeText!('A\0'),
      () => submitA(),
      () => searchA()
    );
    expect(onSearch).not.toHaveBeenCalled();
    await act(async () => submitA());
    await act(async () => searchA());
    await act(async () => submitHandler()());
    expect(onSearch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Remove unsupported characters.');
    // Removing the NUL makes the new valid draft submittable again.
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'C');
    await act(async () => submitHandler()());
    expect(onSearch.mock.calls).toEqual([['C']]);
  });

  it('does not let a retained clear overwrite a newer draft, before or after re-render', async () => {
    await render(<Host />);
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'A');
    const clearA = buttonPress('Clear search');
    await together(
      () => inputProps().onChangeText!('newer'),
      () => clearA()
    );
    expect(onSearch).not.toHaveBeenCalled();
    expect(value()).toBe('newer');
    await act(async () => clearA());
    expect(onSearch).not.toHaveBeenCalled();
    expect(value()).toBe('newer');
    // The current clear still works and empties both the draft and the applied search.
    await act(async () => buttonPress('Clear search')());
    expect(onSearch.mock.calls).toEqual([['']]);
    expect(value()).toBe('');
  });

  it('retires callbacks captured before an applied query change, for submit and clear', async () => {
    await render(<Host />);
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'first');
    const oldSubmit = submitHandler();
    const oldClear = buttonPress('Clear search');
    await act(async () => oldSubmit());
    expect(onSearch.mock.calls).toEqual([['first']]);
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'second');
    onSearch.mockClear();
    await act(async () => oldSubmit());
    await act(async () => oldClear());
    expect(onSearch).not.toHaveBeenCalled();
    expect(value()).toBe('second');
    await act(async () => submitHandler()());
    expect(onSearch.mock.calls).toEqual([['second']]);
    // Callbacks captured while 'third' was only typed are retired once 'third' is applied.
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'third');
    const clearBeforeApplied = buttonPress('Clear search');
    const submitBeforeApplied = submitHandler();
    await act(async () => submitHandler()());
    expect(onSearch.mock.calls.at(-1)).toEqual(['third']);
    onSearch.mockClear();
    await act(async () => {
      clearBeforeApplied();
      submitBeforeApplied();
    });
    expect(onSearch).not.toHaveBeenCalled();
    expect(value()).toBe('third');
  });

  it('keeps the same mounted input and trimmed typing flow while new actions work', async () => {
    await render(<Host />);
    const input = screen.getByLabelText(LABEL);
    await fireEvent.changeText(input, ' TEST ');
    await fireEvent(screen.getByLabelText(LABEL), 'submitEditing');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(onSearch.mock.calls).toEqual([['TEST'], ['TEST']]);
    expect(value()).toBe(' TEST ');
    await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
    expect(onSearch.mock.calls.at(-1)).toEqual(['']);
    expect(value()).toBe('');
  });

  it('ignores every retained callback after unmount', async () => {
    const view = await render(<Host />);
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'A');
    const submitA = submitHandler();
    const clearA = buttonPress('Clear search');
    await view.unmount();
    await act(async () => {
      submitA();
      clearA();
    });
    expect(onSearch).not.toHaveBeenCalled();
  });
});
