import { fireEvent, render, screen } from '@testing-library/react-native';

import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
} from '../../src/alertDialog';
import { Text } from '../../src/text';

/** Renders a dialog with a header, body and footer, open or closed. */
async function renderDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  await render(
    <AlertDialog isOpen={isOpen} onClose={onClose}>
      <AlertDialogBackdrop accessibilityLabel="Close dialog" testID="dialog-backdrop" />
      <AlertDialogContent accessibilityLabel="Coming soon" testID="dialog-content">
        <AlertDialogHeader>
          <Text>Header</Text>
        </AlertDialogHeader>
        <AlertDialogBody>
          <Text>Body</Text>
        </AlertDialogBody>
        <AlertDialogFooter>
          <Text>Footer</Text>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

describe('AlertDialog', () => {
  it('shows its header, body and footer when open, under an accessible name', async () => {
    await renderDialog({ isOpen: true, onClose: jest.fn() });

    for (const text of ['Header', 'Body', 'Footer']) {
      expect(screen.getByText(text)).toBeOnTheScreen();
    }
    expect(screen.getByTestId('dialog-content')).toHaveProp('accessibilityLabel', 'Coming soon');
  });

  it('shows nothing when closed', async () => {
    await renderDialog({ isOpen: false, onClose: jest.fn() });

    expect(screen.queryByText('Header')).toBeNull();
  });

  it('calls onClose when the backdrop is pressed', async () => {
    const onClose = jest.fn();
    await renderDialog({ isOpen: true, onClose });

    await fireEvent.press(screen.getByTestId('dialog-backdrop', { includeHiddenElements: true }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
