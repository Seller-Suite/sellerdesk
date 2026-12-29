import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  Button,
  Text,
} from '@repo/ui';

import { CANCEL_DIALOG_STRINGS } from '../constants';

export type CancelOrderDialogProps = {
  visible: boolean;
  pending: boolean;
  onKeep: () => void;
  onConfirm: () => void;
};

/** Asks before cancelling: the backdrop, Escape and Android Back keep the order, and the title names the dialog. */
export function CancelOrderDialog({ visible, pending, onKeep, onConfirm }: CancelOrderDialogProps) {
  return (
    <AlertDialog isOpen={visible} onClose={onKeep}>
      <AlertDialogBackdrop accessibilityLabel={CANCEL_DIALOG_STRINGS.keep} />
      <AlertDialogContent
        accessibilityLabel={CANCEL_DIALOG_STRINGS.title}
        testID="cancel-order-dialog"
      >
        <AlertDialogHeader>
          <Text accessibilityRole="header" variant="title">
            {CANCEL_DIALOG_STRINGS.title}
          </Text>
        </AlertDialogHeader>
        <AlertDialogBody>
          <Text className="text-muted-foreground">{CANCEL_DIALOG_STRINGS.body}</Text>
        </AlertDialogBody>
        <AlertDialogFooter className="flex-row flex-wrap justify-end gap-2">
          <Button label={CANCEL_DIALOG_STRINGS.keep} onPress={onKeep} variant="secondary" />
          <Button
            label={CANCEL_DIALOG_STRINGS.confirm}
            loading={pending}
            onPress={onConfirm}
            testID="confirm-cancel-order"
          />
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
