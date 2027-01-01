import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  Text,
} from '@repo/ui';
import type { ReactNode, RefObject } from 'react';

type NoticeDialogProps = {
  visible: boolean;
  title: string;
  message?: string;
  /** Extra content under the message, such as a live status line. */
  details?: ReactNode;
  onClose: () => void;
  /** The control that opened the dialog; focus returns to it when the dialog closes. */
  finalFocusRef?: RefObject<unknown>;
  children?: ReactNode;
  testID?: string;
};

/** A small titled dialog with an optional message and details; the caller supplies the actions as children. The backdrop, Escape and Android Back close it, and its accessible name is the title. */
export function NoticeDialog({
  visible,
  title,
  message,
  details,
  onClose,
  finalFocusRef,
  children,
  testID,
}: NoticeDialogProps) {
  return (
    <AlertDialog finalFocusRef={finalFocusRef} isOpen={visible} onClose={onClose}>
      <AlertDialogBackdrop accessibilityLabel="Close dialog" />
      <AlertDialogContent accessibilityLabel={title} testID={testID}>
        <AlertDialogHeader>
          <Text accessibilityRole="header" variant="title">
            {title}
          </Text>
        </AlertDialogHeader>
        {message || details ? (
          <AlertDialogBody>
            {message ? <Text className="text-muted-foreground">{message}</Text> : null}
            {details}
          </AlertDialogBody>
        ) : null}
        <AlertDialogFooter>{children}</AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
