import { createAlertDialog } from '@gluestack-ui/core/alert-dialog/creator';
import type { ComponentProps, ComponentPropsWithRef } from 'react';
import { ScrollView } from 'react-native';

import { Box } from '../box';
import { Pressable } from '../pressable';
import { joinClassNames } from '../utils';

import {
  ALERT_DIALOG_BACKDROP_CLASSES,
  ALERT_DIALOG_BODY_CLASSES,
  ALERT_DIALOG_CONTENT_CLASSES,
  ALERT_DIALOG_FOOTER_CLASSES,
  ALERT_DIALOG_HEADER_CLASSES,
  ALERT_DIALOG_ROOT_CLASSES,
} from './constants';

type BoxProps = ComponentPropsWithRef<typeof Box>;

// Gives a box a fixed set of base classes that callers can extend with their own className.
function withBaseClasses(baseClasses: string) {
  // Renders the box with the base classes first, so a caller's className can override them.
  return function StyledBox({ className, ...props }: BoxProps) {
    return <Box className={joinClassNames(baseClasses, className)} {...props} />;
  };
}

// The gluestack alert dialog mapped to the shared primitives. It opens in a native modal so it needs no overlay provider.
const UIAlertDialog = createAlertDialog({
  Root: withBaseClasses(ALERT_DIALOG_ROOT_CLASSES),
  // Full-screen pressable that dims the page; it is hidden from assistive technology because Escape and the actions close the dialog.
  Backdrop: function StyledBackdrop({
    className,
    ...props
  }: ComponentPropsWithRef<typeof Pressable>) {
    return (
      <Pressable
        accessibilityElementsHidden
        accessibilityRole="none"
        className={joinClassNames(ALERT_DIALOG_BACKDROP_CLASSES, className)}
        dimWhenDisabled={false}
        importantForAccessibility="no-hide-descendants"
        tabIndex={-1}
        {...props}
      />
    );
  },
  Content: withBaseClasses(ALERT_DIALOG_CONTENT_CLASSES),
  Header: withBaseClasses(ALERT_DIALOG_HEADER_CLASSES),
  // Scrolls when the message is taller than the space left in a short window.
  Body: function StyledBody({ className, ...props }: ComponentProps<typeof ScrollView>) {
    return (
      <ScrollView className={joinClassNames(ALERT_DIALOG_BODY_CLASSES, className)} {...props} />
    );
  },
  Footer: withBaseClasses(ALERT_DIALOG_FOOTER_CLASSES),
  CloseButton: Pressable,
});

export type AlertDialogProps = ComponentProps<typeof UIAlertDialog>;

// Dialog root: pass isOpen and onClose. Escape, Android Back and the backdrop call onClose; focus moves into the content and returns to finalFocusRef.
export function AlertDialog(props: AlertDialogProps) {
  return <UIAlertDialog useRNModal {...props} />;
}

export const AlertDialogBackdrop = UIAlertDialog.Backdrop;
export const AlertDialogContent = UIAlertDialog.Content;
export const AlertDialogHeader = UIAlertDialog.Header;
export const AlertDialogBody = UIAlertDialog.Body;
export const AlertDialogFooter = UIAlertDialog.Footer;
