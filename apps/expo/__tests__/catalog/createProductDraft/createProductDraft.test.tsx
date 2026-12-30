import { ThemeModeProvider } from '@repo/ui';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { CreateProductDraft } from '@/catalog/createProductDraft/createProductDraft';

/** Use the real themed form, reducer, options editor and contract validation together. */
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

/** Edit a visible field as a seller would. */
function edit(label: string, value: string) {
  return fireEvent.changeText(screen.getByLabelText(label), value);
}

/** Activate the named form control. */
function press(name: string) {
  return fireEvent.press(screen.getByRole('button', { name }));
}

it('checks a simple product locally and invalidates success as soon as fields change', async () => {
  await render(<CreateProductDraft scopeKey="one" />, { wrapper: Wrapper });
  expect(screen.getByText('Default variant')).toBeOnTheScreen();
  expect(screen.queryByText('Enter a product name.')).toBeNull();
  expect(screen.queryByLabelText(/stock|tax|cost|photo/i)).toBeNull();
  expect(screen.queryByRole('button', { name: /save|submit/i })).toBeNull();
  await edit('Product name', '  ');
  await press('Check draft');
  expect(screen.getByText('Enter a product name.')).toBeOnTheScreen();
  expect(screen.getByText('Enter a price.')).toBeOnTheScreen();
  await edit('Product name', 'Tea');
  await edit('Price for Default variant', '99.50');
  expect(screen.getByText(/Draft is valid/)).toBeOnTheScreen();
  await edit('Category', 'Tea\nCoffee');
  expect(screen.getByText('Use a shorter single-line category.')).toBeOnTheScreen();
  expect(screen.queryByText(/Draft is valid/)).toBeNull();
  await edit('Category', 'Drinks');
  await edit('Description', 'bad\0text');
  expect(screen.getByText(/shorter description/)).toBeOnTheScreen();
  await edit('Description', 'Green tea\nLoose leaf');
  expect(screen.getByText(/Draft is valid/)).toBeOnTheScreen();
  await edit('Product name', 'a'.repeat(201));
  expect(screen.getByText(/shorter single-line product name/)).toBeOnTheScreen();
});

it('checks every generated variant and clears the whole form on a scope change', async () => {
  const view = await render(<CreateProductDraft scopeKey="one" />, { wrapper: Wrapper });
  await edit('Product name', 'Shirt');
  await press('Add option');
  await edit('Option 1 name', 'Size');
  await edit('Size value 1', 'S');
  await press('Add value to Size');
  await edit('Size value 2', 'M');
  await edit('Price for Size: S', '100');
  await press('Check draft');
  expect(screen.getByText('Review the highlighted fields above.')).toBeOnTheScreen();
  expect(screen.getByText('Enter a price.')).toBeOnTheScreen();
  await edit('Price for Size: M', '110');
  expect(screen.getByText(/Draft is valid/)).toBeOnTheScreen();
  expect(screen.getByLabelText('Product name').props.value).toBe('Shirt');
  await view.rerender(<CreateProductDraft scopeKey="two" />);
  expect(screen.getByLabelText('Product name').props.value).toBe('');
  expect(screen.getByText('Default variant')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Price for Size: M')).toBeNull();
  expect(screen.queryByText(/Draft is valid/)).toBeNull();
});
