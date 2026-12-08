import { fireEvent, render, screen } from '@testing-library/react-native';

import { Text } from '../../src/text';
import { ListRow } from '../../src/listRow';

describe('ListRow', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders as a button named by its title and subtitle', async () => {
    await render(
      <ListRow onPress={jest.fn()} subtitle="Order placed, 2 items" title="Asha Verma" />
    );

    const row = screen.getByRole('button', { name: 'Asha Verma, Order placed, 2 items' });

    expect(row).toBeOnTheScreen();
    expect(screen.getByText('Asha Verma')).toBeOnTheScreen();
    expect(screen.getByText('Order placed, 2 items')).toBeOnTheScreen();
  });

  it('names the row by its title alone when there is no subtitle', async () => {
    await render(<ListRow onPress={jest.fn()} title="Asha Verma" />);

    expect(screen.getByRole('button', { name: 'Asha Verma' })).toBeOnTheScreen();
  });

  it('uses a caller-supplied accessible name over the default', async () => {
    await render(
      <ListRow
        accessibilityLabel="Open chat with Asha Verma"
        onPress={jest.fn()}
        title="Asha Verma"
      />
    );

    expect(screen.getByRole('button', { name: 'Open chat with Asha Verma' })).toBeOnTheScreen();
  });

  it('reports the selected state to assistive technology and paints the selected surface', async () => {
    await render(
      <>
        <ListRow onPress={jest.fn()} selected title="Selected row" />
        <ListRow onPress={jest.fn()} title="Other row" />
      </>
    );

    expect(screen.getByRole('button', { name: 'Selected row', selected: true })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Other row', selected: false })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Selected row' }).props.className).toContain(
      'bg-accent'
    );
    expect(screen.getByRole('button', { name: 'Other row' }).props.className).not.toContain(
      'bg-accent'
    );
  });

  it('gives the row a 44 pt minimum height', async () => {
    await render(<ListRow onPress={jest.fn()} title="Asha Verma" />);

    expect(screen.getByRole('button', { name: 'Asha Verma' }).props.className).toContain(
      'min-h-11'
    );
  });

  it('calls onPress when pressed', async () => {
    const onPress = jest.fn();

    await render(<ListRow onPress={onPress} title="Asha Verma" />);
    await fireEvent.press(screen.getByRole('button', { name: 'Asha Verma' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('renders the leading and trailing slots as given', async () => {
    await render(
      <ListRow
        leading={<Text>AV</Text>}
        onPress={jest.fn()}
        title="Asha Verma"
        trailing={<Text>10:42</Text>}
      />
    );

    expect(screen.getByText('AV')).toBeOnTheScreen();
    expect(screen.getByText('10:42')).toBeOnTheScreen();
  });

  it('omits the slot wrappers when no slots are given', async () => {
    await render(<ListRow onPress={jest.fn()} title="Asha Verma" />);

    expect(screen.getByRole('button', { name: 'Asha Verma' }).children).toHaveLength(1);
  });

  it('truncates a long title to one line', async () => {
    await render(<ListRow onPress={jest.fn()} title="A very long customer name" />);

    expect(screen.getByText('A very long customer name').props.numberOfLines).toBe(1);
  });
});
