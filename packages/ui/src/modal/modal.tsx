import { type ComponentRef, useRef } from 'react';
import { Modal as NativeModal, Platform, ScrollView, View } from 'react-native';

import { Box } from '../box';
import { moveFocusIntoOverlay, OverlayHeader, useOverlayBehavior } from '../overlay';
import { OVERLAY_SCRIM_FOCUS_PROPS } from '../overlay/constants';
import { Pressable } from '../pressable';
import { useIsWideLayout } from '../screen';

import {
  MODAL_BACKDROP_CLASSES,
  MODAL_BODY_CLASSES,
  MODAL_BODY_CONTENT_CLASSES,
  MODAL_FOOTER_CLASSES,
  MODAL_NARROW_DIALOG_CLASSES,
  MODAL_NARROW_FRAME_CLASSES,
  MODAL_WIDE_DIALOG_CLASSES,
  MODAL_WIDE_FRAME_CLASSES,
} from './constants';
import type { ModalBodyProps, ModalFooterProps, ModalProps } from './types';

export type { ModalBodyProps, ModalFooterProps, ModalProps } from './types';

// Centred dialog on wide layouts and full screen on narrow ones; Escape on web, Android back and the backdrop close it.
export function Modal({
  isOpen,
  onClose,
  title,
  children,
  closeLabel = 'Close',
  topInset = 0,
  bottomInset = 0,
}: ModalProps) {
  const isWide = useIsWideLayout();
  const isWeb = Platform.OS === 'web';
  const dialogRef = useRef<ComponentRef<typeof View>>(null);
  const headingRef = useRef<ComponentRef<typeof View>>(null);
  const { requestClose, restoreOpenerFocus } = useOverlayBehavior({ isOpen, onClose });

  return (
    <NativeModal
      animationType="fade"
      onDismiss={restoreOpenerFocus}
      onRequestClose={requestClose}
      onShow={() => moveFocusIntoOverlay(dialogRef.current, headingRef.current)}
      transparent
      visible={isOpen}
    >
      <Box className={isWide ? MODAL_WIDE_FRAME_CLASSES : MODAL_NARROW_FRAME_CLASSES}>
        <Pressable
          accessibilityRole="none"
          accessible={false}
          className={MODAL_BACKDROP_CLASSES}
          focusable={false}
          onPress={onClose}
          testID="modal-backdrop"
          {...OVERLAY_SCRIM_FOCUS_PROPS}
        />
        {/* Insets are runtime safe-area values, which class names cannot express, so only the full-screen dialog takes them inline. */}
        <View
          accessibilityLabel={title}
          accessibilityViewIsModal
          aria-modal={isWeb ? true : undefined}
          className={isWide ? MODAL_WIDE_DIALOG_CLASSES : MODAL_NARROW_DIALOG_CLASSES}
          focusable={false}
          ref={dialogRef}
          role={isWeb ? 'dialog' : undefined}
          style={isWide ? undefined : { paddingTop: topInset, paddingBottom: bottomInset }}
        >
          <OverlayHeader
            closeLabel={closeLabel}
            headingRef={headingRef}
            onClose={onClose}
            title={title}
          />
          {children}
        </View>
      </Box>
    </NativeModal>
  );
}

// Scrollable middle section of a Modal; its content scrolls while the header and footer stay in place.
export function ModalBody({ children }: ModalBodyProps) {
  return (
    <ScrollView className={MODAL_BODY_CLASSES} keyboardShouldPersistTaps="handled">
      <Box className={MODAL_BODY_CONTENT_CLASSES}>{children}</Box>
    </ScrollView>
  );
}

// Sticky action row for a Modal; it sits outside the scroll area so the actions stay visible.
export function ModalFooter({ children }: ModalFooterProps) {
  return <Box className={MODAL_FOOTER_CLASSES}>{children}</Box>;
}
