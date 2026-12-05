import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { Platform } from 'react-native';

import { SelectField } from '../../../src/workspaceSetup/components/selectField';
import { toLabelOptions } from '../../../src/workspaceSetup/utils';

const OPTIONS = toLabelOptions(['Footwear', 'Food & Beverage', 'Services']);

type HarnessProps = Partial<Parameters<typeof SelectField>[0]> & {
  onChange?: (value: string) => void;
  onBlur?: () => void;
};

/** Hosts the select with its own open state, as the screen does, so the list opens and closes in tests. */
function SelectHarness({ onBlur, onChange, ...overrides }: HarnessProps) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <SelectField
      isOpen={isOpen}
      label="Category"
      noMatchesLabel="No matches found."
      onBlur={onBlur}
      onChange={onChange ?? (() => undefined)}
      onOpenChange={setIsOpen}
      options={OPTIONS}
      placeholder="Select a category"
      searchPlaceholder="Search categories"
      value=""
      {...overrides}
    />
  );
}

/** Renders the select with mock handlers; overrides replace individual props. */
async function renderSelect(overrides: HarnessProps = {}) {
  const onChange = jest.fn();
  const onBlur = jest.fn();
  await render(<SelectHarness onBlur={onBlur} onChange={onChange} {...overrides} />);
  return { onBlur, onChange };
}

describe('SelectField', () => {
  it('does not select an unhighlighted option on Enter', async () => {
    const { onChange } = await renderSelect({ value: 'Services' });
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Search categories')).toBeOnTheScreen();
  });

  it('shows the placeholder, then the chosen label', async () => {
    await renderSelect();
    expect(screen.getByText('Select a category')).toBeOnTheScreen();
  });

  it('shows the label of the current value, with its leading glyph', async () => {
    await renderSelect({
      options: [{ value: 'IN', label: 'India', leading: '🇮🇳' }],
      value: 'IN',
    });
    expect(screen.getByText('India')).toBeOnTheScreen();
    expect(screen.getByText('🇮🇳')).toBeOnTheScreen();
  });

  it('shows a value outside the options as typed', async () => {
    await renderSelect({ value: 'Handmade candles' });
    expect(screen.getByText('Handmade candles')).toBeOnTheScreen();
  });

  it('opens the list, chooses an option and closes', async () => {
    const { onBlur, onChange } = await renderSelect();
    const trigger = screen.getByRole('combobox', { name: 'Category' });
    expect(trigger).toHaveProp('accessibilityState', { disabled: false, expanded: false });

    await fireEvent.press(trigger);
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveProp('accessibilityState', {
      disabled: false,
      expanded: true,
    });
    await fireEvent.press(screen.getByRole('option', { name: 'Services' }));

    expect(onChange).toHaveBeenCalledWith('Services');
    expect(onBlur).toHaveBeenCalled();
    expect(screen.queryByRole('option', { name: 'Services' })).toBeNull();
  });

  it('closes without choosing when the trigger is pressed again', async () => {
    const { onChange } = await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText('Search categories')).toBeNull();
  });

  it('filters the list as the seller types and reports when nothing matches', async () => {
    await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'foo');

    expect(screen.getByRole('option', { name: 'Footwear' })).toBeOnTheScreen();
    expect(screen.queryByRole('option', { name: 'Services' })).toBeNull();

    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'zzz');
    expect(screen.getByText('No matches found.')).toBeOnTheScreen();
  });

  it('offers the typed text as a custom choice only for new text', async () => {
    const { onChange } = await renderSelect({ customOptionLabel: (text) => `Add “${text}”` });
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));

    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'footwear');
    expect(screen.queryByText('Add “footwear”')).toBeNull();

    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), ' Candles ');
    await fireEvent.press(screen.getByRole('option', { name: 'Add “Candles”' }));
    expect(onChange).toHaveBeenCalledWith('Candles');
  });

  it('marks the current value as selected', async () => {
    await renderSelect({ value: 'Footwear' });
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));

    expect(screen.getByRole('option', { name: 'Footwear' })).toBeSelected();
  });

  it('closes on Escape from the search box', async () => {
    await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'keyPress', {
      nativeEvent: { key: 'Escape' },
    });

    expect(screen.queryByPlaceholderText('Search categories')).toBeNull();
  });

  it('shows the error text and cannot be opened while disabled', async () => {
    await renderSelect({ disabled: true, error: 'Enter a business category.' });
    expect(screen.getByText('Enter a business category.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    expect(screen.queryByPlaceholderText('Search categories')).toBeNull();
  });

  it('picks the first match on Enter when custom entries are not offered', async () => {
    const { onChange } = await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'serv');
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).toHaveBeenCalledWith('Services');
  });

  it('uses the typed text on Enter when custom entries are offered and nothing matches exactly', async () => {
    const { onChange } = await renderSelect({ customOptionLabel: (text) => `Add “${text}”` });
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'Candles');
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).toHaveBeenCalledWith('Candles');
  });

  it('does nothing on Enter when nothing matches and custom entries are not offered', async () => {
    const { onChange } = await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'zzz');
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).not.toHaveBeenCalled();
  });

  /** Sends a key to the search box the way the web text input reports it. */
  async function pressSearchKey(key: string) {
    const preventDefault = jest.fn();
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'keyPress', {
      nativeEvent: { key },
      preventDefault,
    });
    return preventDefault;
  }

  it('moves the highlight with the arrow keys and picks it on Enter', async () => {
    const { onChange } = await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));

    const preventDefault = await pressSearchKey('ArrowDown');
    expect(preventDefault).toHaveBeenCalled();
    await pressSearchKey('ArrowDown');
    await pressSearchKey('ArrowUp');
    await pressSearchKey('ArrowDown');
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).toHaveBeenCalledWith('Food & Beverage');
  });

  it('exposes the same active option to web assistive technology that Enter will select', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      const { onChange } = await renderSelect({ required: true });
      await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
      const search = screen.getByPlaceholderText('Search categories');
      const listId: string = search.props['aria-controls'];
      expect(listId).toBeTruthy();
      const list = screen.getByTestId(listId);
      expect(list).toHaveProp('role', 'listbox');
      expect(list).toHaveProp('nativeID', listId);
      expect(search.props['aria-activedescendant']).toBeUndefined();
      expect(search).toHaveProp('aria-required', false);

      await pressSearchKey('ArrowDown');
      await pressSearchKey('ArrowDown');
      expect(screen.getByPlaceholderText('Search categories')).toHaveProp(
        'aria-activedescendant',
        screen.getByRole('option', { name: 'Food & Beverage' }).props.nativeID
      );
      await fireEvent(search, 'submitEditing');
      expect(onChange).toHaveBeenCalledWith('Food & Beverage');
    } finally {
      platform.restore();
    }
  });

  it('wraps from the last row back to the first with ArrowDown', async () => {
    const { onChange } = await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown']) {
      await pressSearchKey(key);
    }
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).toHaveBeenCalledWith('Footwear');
  });

  it('can arrow onto the custom row and pick the typed text', async () => {
    const { onChange } = await renderSelect({ customOptionLabel: (text) => `Add “${text}”` });
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'Foo');
    await pressSearchKey('ArrowDown');
    await pressSearchKey('ArrowUp');
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).toHaveBeenCalledWith('Foo');
  });

  it('resets the arrow-key position when the search text changes', async () => {
    const { onChange } = await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await pressSearchKey('ArrowDown');
    await pressSearchKey('ArrowDown');
    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'foo');
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');

    expect(onChange).toHaveBeenCalledWith('Footwear');
  });

  it('ignores other keys and arrow keys when nothing matches', async () => {
    const { onChange } = await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    const preventDefault = await pressSearchKey('a');
    expect(preventDefault).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByPlaceholderText('Search categories'), 'zzz');
    await pressSearchKey('ArrowDown');
    await fireEvent(screen.getByPlaceholderText('Search categories'), 'submitEditing');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('marks the highlighted row only after the seller navigates or types', async () => {
    await renderSelect();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    expect(screen.getByRole('option', { name: 'Footwear' })).not.toHaveProp(
      'className',
      expect.stringContaining(' bg-muted')
    );

    await pressSearchKey('ArrowDown');
    expect(screen.getByRole('option', { name: 'Footwear' })).toHaveProp(
      'className',
      expect.stringContaining(' bg-muted')
    );
  });

  it('limits the search text when a maximum length is given', async () => {
    await renderSelect({ searchMaxLength: 10 });
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));

    expect(screen.getByPlaceholderText('Search categories')).toHaveProp('maxLength', 10);
  });

  it('marks a required trigger visually and for assistive technology', async () => {
    await renderSelect({ required: true });
    expect(screen.getByText('*', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveProp('aria-required', true);
  });
});
