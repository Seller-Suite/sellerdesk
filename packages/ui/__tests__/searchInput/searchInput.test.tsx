import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';

import { SearchInput, type SearchInputProps } from '../../src/searchInput';

// Controlled wrapper so the field behaves like a real search box in these tests.
function ControlledSearchInput(props: Omit<SearchInputProps, 'onChangeText' | 'value'>) {
  const [value, setValue] = useState('');

  return <SearchInput {...props} onChangeText={setValue} value={value} />;
}

describe('SearchInput', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses a search return key, turns off the native clear button and shows the placeholder', async () => {
    await render(
      <SearchInput
        accessibilityLabel="Search conversations"
        onChangeText={jest.fn()}
        placeholder="Search conversations"
        value=""
      />
    );

    const input = screen.getByLabelText('Search conversations');

    expect(input.props.returnKeyType).toBe('search');
    expect(input.props.clearButtonMode).toBe('never');
    expect(input.props.placeholder).toBe('Search conversations');
  });

  it('shows no clear button while the field is empty', async () => {
    await render(<SearchInput accessibilityLabel="Search" onChangeText={jest.fn()} value="" />);

    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });

  it('reports typed text through onChangeText', async () => {
    const onChangeText = jest.fn();

    await render(<SearchInput accessibilityLabel="Search" onChangeText={onChangeText} value="" />);
    await fireEvent.changeText(screen.getByLabelText('Search'), 'Asha');

    expect(onChangeText).toHaveBeenCalledWith('Asha');
  });

  it('shows a 44 pt clear button with the default label while the field has text', async () => {
    await render(<SearchInput accessibilityLabel="Search" onChangeText={jest.fn()} value="Asha" />);

    const clearButton = screen.getByRole('button', { name: 'Clear search' });

    expect(clearButton.props.className).toContain('size-11');
  });

  it('hides the clear button while the field is not editable, even when it has text', async () => {
    await render(
      <SearchInput
        accessibilityLabel="Search"
        editable={false}
        onChangeText={jest.fn()}
        value="Asha"
      />
    );

    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    expect(screen.getByLabelText('Search').props.editable).toBe(false);
  });

  it('uses a caller-supplied clear label', async () => {
    await render(
      <SearchInput
        accessibilityLabel="Search"
        clearAccessibilityLabel="Clear customer search"
        onChangeText={jest.fn()}
        value="Asha"
      />
    );

    expect(screen.getByRole('button', { name: 'Clear customer search' })).toBeOnTheScreen();
  });

  it('empties the field through onChangeText and then calls onClear', async () => {
    const callOrder: string[] = [];
    const onChangeText = jest.fn(() => {
      callOrder.push('changeText');
    });
    const onClear = jest.fn(() => {
      callOrder.push('clear');
    });

    await render(
      <SearchInput
        accessibilityLabel="Search"
        onChangeText={onChangeText}
        onClear={onClear}
        value="Asha"
      />
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));

    expect(onChangeText).toHaveBeenCalledWith('');
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['changeText', 'clear']);
  });

  it('hides the clear button again once the field is emptied', async () => {
    await render(<ControlledSearchInput accessibilityLabel="Search" />);

    await fireEvent.changeText(screen.getByLabelText('Search'), 'Asha');
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));

    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    expect(screen.getByLabelText('Search').props.value).toBe('');
  });

  it('adds left padding for the icon always and right padding only while the field has text', async () => {
    await render(
      <>
        <SearchInput accessibilityLabel="Empty" onChangeText={jest.fn()} value="" />
        <SearchInput accessibilityLabel="Filled" onChangeText={jest.fn()} value="Asha" />
      </>
    );

    expect(screen.getByLabelText('Empty').props.className).toContain('pl-10');
    expect(screen.getByLabelText('Empty').props.className).not.toContain('pr-10');
    expect(screen.getByLabelText('Filled').props.className).toContain('pr-10');
  });

  it('appends caller className after the search classes', async () => {
    await render(
      <SearchInput accessibilityLabel="Search" className="mt-2" onChangeText={jest.fn()} value="" />
    );

    expect(screen.getByLabelText('Search').props.className).toMatch(/ mt-2$/);
  });
});
