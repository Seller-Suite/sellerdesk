import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import { CreateWorkspaceScreen } from '../../src/workspaceSetup';
import type { WorkspaceSetupResult, WorkspaceSetupScreenProps } from '../../src/workspaceSetup';
import { WORKSPACE_SETUP_COPY } from '../../src/workspaceSetup/constants';

/** Sets the window width the layout reads through useWindowDimensions. */
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** Renders the setup screen with a resolving create action; overrides replace the handlers. */
async function renderSetupScreen(overrides: Partial<WorkspaceSetupScreenProps> = {}) {
  const props: WorkspaceSetupScreenProps = {
    onCreateWorkspace: jest.fn(async (): Promise<WorkspaceSetupResult> => ({ ok: true })),
    onCreated: jest.fn(),
    ...overrides,
  };
  await render(<CreateWorkspaceScreen {...props} />);
  return props;
}

/** Types a business name and picks a category by typing it as a custom entry. */
async function fillRequiredFields(name = '  The Linen Boutique ') {
  await fireEvent.changeText(screen.getByLabelText(/^Business name/), name);
  await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
  await fireEvent.press(screen.getByRole('option', { name: 'Footwear' }));
}

describe('CreateWorkspaceScreen', () => {
  afterEach(async () => {
    await act(async () => setWindowWidth(390));
  });

  it('renders the heading, the fields with India and INR preselected, and the submit button', async () => {
    await renderSetupScreen();

    expect(screen.getByRole('header', { name: 'Set up your business' })).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Business name/)).toBeOnTheScreen();
    expect(screen.getByText('Select a category')).toBeOnTheScreen();
    expect(screen.getByText('India')).toBeOnTheScreen();
    expect(screen.getByText('INR — Indian Rupee')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Create business' })).toBeOnTheScreen();
  });

  it('uses the compact welcome banner on narrow screens and the full panel on wide ones', async () => {
    await renderSetupScreen();
    expect(screen.getByTestId('workspace-setup-narrow')).toBeOnTheScreen();
    expect(screen.queryByText(/Set up your business in a few steps/)).toBeNull();
  });

  it('shows the welcome text and footer beside the form on wide screens', async () => {
    await act(async () => setWindowWidth(1280));
    await renderSetupScreen();

    expect(screen.getByTestId('workspace-setup-wide')).toBeOnTheScreen();
    expect(screen.getByText(/Set up your business in a few steps/)).toBeOnTheScreen();
    expect(screen.getByText('© 2026 SellerDesk')).toBeOnTheScreen();
  });

  it('keeps the optional details collapsed until the header is pressed', async () => {
    await renderSetupScreen();
    expect(screen.queryByLabelText('Website URL')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Additional details (optional)' }));
    expect(screen.getByLabelText('Website URL')).toBeOnTheScreen();
    expect(screen.getByLabelText('Tax ID')).toBeOnTheScreen();
    expect(screen.getByLabelText('Company email')).toBeOnTheScreen();
    expect(screen.getByLabelText('Description')).toBeOnTheScreen();
  });

  it('does not submit and shows the required messages when name and category are empty', async () => {
    const props = await renderSetupScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    expect(await screen.findByText('Enter a business name.')).toBeOnTheScreen();
    expect(screen.getByText('Enter a business category.')).toBeOnTheScreen();
    expect(props.onCreateWorkspace).not.toHaveBeenCalled();
  });

  it('submits the trimmed values with the chosen category, country and currency', async () => {
    const props = await renderSetupScreen();
    await fillRequiredFields();
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    await waitFor(() =>
      expect(props.onCreateWorkspace).toHaveBeenCalledWith({
        name: 'The Linen Boutique',
        category: 'Footwear',
        country: 'IN',
        currency: 'INR',
        description: '',
        websiteUrl: '',
        taxId: '',
        companyEmail: '',
      })
    );
    expect(props.onCreated).toHaveBeenCalledTimes(1);
  });

  it('lets the seller type a category that is not in the list', async () => {
    const props = await renderSetupScreen();
    await fireEvent.changeText(screen.getByLabelText(/^Business name/), 'Wick & Wax');
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent.changeText(
      screen.getByPlaceholderText('Search or type a category'),
      'Handmade candles'
    );
    await fireEvent.press(screen.getByRole('option', { name: 'Add “Handmade candles”' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    await waitFor(() =>
      expect(props.onCreateWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'Handmade candles' })
      )
    );
  });

  it('changes the country and currency from their searchable lists', async () => {
    const props = await renderSetupScreen();
    await fillRequiredFields();

    await fireEvent.press(screen.getByRole('combobox', { name: 'Country' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Search countries'), 'united st');
    await fireEvent.press(screen.getByRole('option', { name: 'United States' }));

    await fireEvent.press(screen.getByRole('combobox', { name: 'Currency' }));
    await fireEvent.changeText(screen.getByPlaceholderText('Search currencies'), 'usd');
    await fireEvent.press(screen.getByRole('option', { name: 'USD — US Dollar' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    await waitFor(() =>
      expect(props.onCreateWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ country: 'US', currency: 'USD' })
      )
    );
  });

  it('switches the currency to the new country’s currency until the seller picks one themselves', async () => {
    const props = await renderSetupScreen();
    await fillRequiredFields();

    await fireEvent.press(screen.getByRole('combobox', { name: 'Country' }));
    await fireEvent.press(screen.getByRole('option', { name: 'United States' }));
    expect(screen.getByText('USD — US Dollar')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('combobox', { name: 'Currency' }));
    await fireEvent.press(screen.getByRole('option', { name: 'EUR — Euro' }));
    await fireEvent.press(screen.getByRole('combobox', { name: 'Country' }));
    await fireEvent.press(screen.getByRole('option', { name: 'Japan' }));
    expect(screen.getByText('EUR — Euro')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    await waitFor(() =>
      expect(props.onCreateWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ country: 'JP', currency: 'EUR' })
      )
    );
  });

  it('starts on the initial country with its currency', async () => {
    await renderSetupScreen({ initialCountry: 'GB' });
    expect(screen.getByText('United Kingdom')).toBeOnTheScreen();
    expect(screen.getByText('GBP — British Pound')).toBeOnTheScreen();
  });

  it('falls back to India and rupees for an unknown initial country', async () => {
    await renderSetupScreen({ initialCountry: 'ZZ' });
    expect(screen.getByText('India')).toBeOnTheScreen();
    expect(screen.getByText('INR — Indian Rupee')).toBeOnTheScreen();
  });

  it('closes an open list when the area outside the form is pressed', async () => {
    await renderSetupScreen();
    expect(
      screen.queryByTestId('workspace-setup-backdrop', { includeHiddenElements: true })
    ).toBeNull();

    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    expect(screen.getByPlaceholderText('Search or type a category')).toBeOnTheScreen();
    await fireEvent.press(
      screen.getByTestId('workspace-setup-backdrop', { includeHiddenElements: true })
    );

    expect(screen.queryByPlaceholderText('Search or type a category')).toBeNull();
    expect(
      screen.queryByTestId('workspace-setup-backdrop', { includeHiddenElements: true })
    ).toBeNull();
  });

  it('closes an open list when the form heading is pressed', async () => {
    await renderSetupScreen();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent(
      screen.getByRole('header', { name: WORKSPACE_SETUP_COPY.heading }),
      'pointerDown'
    );

    expect(screen.queryByPlaceholderText('Search or type a category')).toBeNull();
  });

  it('closes an open list when another field takes focus', async () => {
    await renderSetupScreen();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    await fireEvent(screen.getByLabelText(/^Business name/), 'focus');

    expect(screen.queryByPlaceholderText('Search or type a category')).toBeNull();
  });

  it('validates the optional details only when they are filled in', async () => {
    const props = await renderSetupScreen();
    await fillRequiredFields();
    await fireEvent.press(screen.getByRole('button', { name: 'Additional details (optional)' }));
    await fireEvent.changeText(screen.getByLabelText('Website URL'), 'acme.example.test');
    await fireEvent.changeText(screen.getByLabelText('Company email'), 'nope');
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    expect(
      await screen.findByText('Enter a website address starting with http:// or https://.')
    ).toBeOnTheScreen();
    expect(props.onCreateWorkspace).not.toHaveBeenCalled();
  });

  it('shows server field messages, opens the optional section for them and keeps the entries', async () => {
    const onCreateWorkspace = jest.fn(async (): Promise<WorkspaceSetupResult> => ({
      ok: false,
      error: {
        message: 'Check the highlighted fields.',
        fields: { name: 'That name is taken.', taxId: 'Tax ID is not valid.' },
      },
    }));
    const props = await renderSetupScreen({ onCreateWorkspace });
    await fillRequiredFields('Acme');
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    expect(await screen.findByText('That name is taken.')).toBeOnTheScreen();
    expect(screen.getByText('Tax ID is not valid.')).toBeOnTheScreen();
    expect(screen.getByText('Check the highlighted fields.')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Business name/)).toHaveProp('value', 'Acme');
    expect(props.onCreated).not.toHaveBeenCalled();
  });

  it('shows a network failure in the banner and offers a retry that succeeds', async () => {
    const onCreateWorkspace = jest
      .fn<Promise<WorkspaceSetupResult>, []>()
      .mockResolvedValueOnce({
        ok: false,
        error: { message: 'We couldn’t reach SellerDesk.', isNetworkError: true },
      })
      .mockResolvedValueOnce({ ok: true });
    const props = await renderSetupScreen({ onCreateWorkspace });
    await fillRequiredFields('Acme');
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    expect(await screen.findByText('We couldn’t reach SellerDesk.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(props.onCreated).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('We couldn’t reach SellerDesk.')).toBeNull();
  });

  it('blocks a second submit while the first is still running', async () => {
    let finish: (result: WorkspaceSetupResult) => void = () => undefined;
    const onCreateWorkspace = jest.fn(
      () => new Promise<WorkspaceSetupResult>((resolve) => (finish = resolve))
    );
    await renderSetupScreen({ onCreateWorkspace });
    await fillRequiredFields('Acme');
    await act(async () => {
      void fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    });
    await waitFor(() => expect(onCreateWorkspace).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Create business' })).toBeDisabled();

    await act(async () => {
      void fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    });
    expect(onCreateWorkspace).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true }));
  });

  it('works without an onCreated callback', async () => {
    const props = await renderSetupScreen({ onCreated: undefined });
    await fillRequiredFields('Acme');
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));

    await waitFor(() => expect(props.onCreateWorkspace).toHaveBeenCalledTimes(1));
  });

  it('keeps only one list open at a time', async () => {
    await renderSetupScreen();
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    expect(screen.getByPlaceholderText('Search or type a category')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('combobox', { name: 'Country' }));
    expect(screen.queryByPlaceholderText('Search or type a category')).toBeNull();
    expect(screen.getByPlaceholderText('Search countries')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('combobox', { name: 'Currency' }));
    expect(screen.queryByPlaceholderText('Search countries')).toBeNull();
    expect(screen.getByPlaceholderText('Search currencies')).toBeOnTheScreen();
  });

  it('limits the category search to the longest accepted category', async () => {
    await renderSetupScreen();
    await fireEvent.changeText(screen.getByLabelText(/^Business name/), 'Acme');
    await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
    expect(screen.getByPlaceholderText('Search or type a category')).toHaveProp('maxLength', 80);
  });
});
