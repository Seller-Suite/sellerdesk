import { Box, Pressable, Text } from '@repo/ui';
import type { ReactNode } from 'react';
import { Modal } from 'react-native';

type NoticeDialogProps = {
  visible: boolean;
  title: string;
  message?: string;
  onClose: () => void;
  children?: ReactNode;
  testID?: string;
};

/** Centres a small titled dialog over a dimmed backdrop; pressing the backdrop, Escape or Android Back closes it, and the caller supplies the actions as children. */
export function NoticeDialog({
  visible,
  title,
  message,
  onClose,
  children,
  testID,
}: NoticeDialogProps) {
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>
      <Box className="flex-1 items-center justify-center bg-overlay p-4">
        <Pressable
          accessibilityElementsHidden
          accessibilityLabel="Close dialog"
          accessibilityRole="none"
          className="absolute inset-0"
          dimWhenDisabled={false}
          importantForAccessibility="no-hide-descendants"
          onPress={onClose}
          tabIndex={-1}
        />
        <Box
          accessibilityViewIsModal
          className="w-full max-w-sm gap-4 rounded-md border border-border bg-card p-6"
          role="dialog"
          testID={testID}
        >
          <Text accessibilityRole="header" variant="title">
            {title}
          </Text>
          {message ? <Text className="text-muted-foreground">{message}</Text> : null}
          {children}
        </Box>
      </Box>
    </Modal>
  );
}
