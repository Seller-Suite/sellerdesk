import { type ComponentRef, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Modal as NativeModal,
  Platform,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';

import { Box } from '../box';
import { OVERLAY_FALLBACK_SLIDE_OFFSET, OVERLAY_SCRIM_FOCUS_PROPS } from '../overlay/constants';
import { moveFocusIntoOverlay, OverlayHeader, useOverlayBehavior } from '../overlay';
import { Pressable } from '../pressable';

import {
  BOTTOM_SHEET_BACKDROP_CLASSES,
  BOTTOM_SHEET_CONTENT_CLASSES,
  BOTTOM_SHEET_HANDLE_CLASSES,
  BOTTOM_SHEET_HANDLE_WRAPPER_CLASSES,
  BOTTOM_SHEET_SURFACE_CLASSES,
  SHEET_SLIDE_DURATION_MS,
} from './constants';
import type { BottomSheetProps } from './types';
import { resolveBottomSheetMaxHeight } from './utils';

export type { BottomSheetProps } from './types';

// Slide-up sheet for mobile: it rises from the bottom, and the scrim, Escape on web, Android back and the close button dismiss it.
// The sheet is capped at a share of the window height and its body scrolls, so long content stays reachable.
export function BottomSheet({
  isOpen,
  onClose,
  title,
  children,
  closeLabel = 'Close',
  bottomInset = 0,
}: BottomSheetProps) {
  const isWeb = Platform.OS === 'web';
  const { height: windowHeight } = useWindowDimensions();
  const sheetRef = useRef<ComponentRef<typeof View>>(null);
  const headingRef = useRef<ComponentRef<typeof View>>(null);
  const [slideProgress] = useState(() => new Animated.Value(0));
  const [sheetHeight, setSheetHeight] = useState(0);
  const { requestClose, restoreOpenerFocus } = useOverlayBehavior({ isOpen, onClose });

  // Restarts the slide-in each time the sheet opens; the native driver is used on native only, because web does not support it.
  useEffect(() => {
    if (!isOpen) return undefined;

    slideProgress.setValue(0);
    const slideAnimation = Animated.timing(slideProgress, {
      toValue: 1,
      duration: SHEET_SLIDE_DURATION_MS,
      useNativeDriver: !isWeb,
    });
    slideAnimation.start();

    return () => slideAnimation.stop();
  }, [isOpen, isWeb, slideProgress]);

  // Maps the slide progress to a downward offset: the measured sheet height before the slide, and 0 when fully raised.
  const translateY = slideProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [sheetHeight > 0 ? sheetHeight : OVERLAY_FALLBACK_SLIDE_OFFSET, 0],
  });

  return (
    <NativeModal
      animationType="none"
      onDismiss={restoreOpenerFocus}
      onRequestClose={requestClose}
      onShow={() => moveFocusIntoOverlay(sheetRef.current, headingRef.current)}
      transparent
      visible={isOpen}
    >
      <Box className="flex-1 justify-end">
        <Pressable
          accessibilityRole="none"
          accessible={false}
          className={BOTTOM_SHEET_BACKDROP_CLASSES}
          focusable={false}
          onPress={onClose}
          testID="bottom-sheet-backdrop"
          {...OVERLAY_SCRIM_FOCUS_PROPS}
        />
        {/* The slide offset is an animated runtime value, so the sheet's transform is set inline. */}
        <Animated.View
          accessibilityLabel={title}
          accessibilityViewIsModal
          aria-modal={isWeb ? true : undefined}
          focusable={false}
          onLayout={(event) => setSheetHeight(event.nativeEvent.layout.height)}
          ref={sheetRef}
          role={isWeb ? 'dialog' : undefined}
          style={{ transform: [{ translateY }] }}
        >
          {/* The bottom inset and the height cap are runtime values, so they are applied inline to the surface, which keeps the background under the home indicator. */}
          <Box
            className={BOTTOM_SHEET_SURFACE_CLASSES}
            style={{
              paddingBottom: bottomInset,
              maxHeight: resolveBottomSheetMaxHeight(windowHeight),
            }}
            testID="bottom-sheet-surface"
          >
            <Box className={BOTTOM_SHEET_HANDLE_WRAPPER_CLASSES}>
              <Box className={BOTTOM_SHEET_HANDLE_CLASSES} />
            </Box>
            <OverlayHeader
              closeLabel={closeLabel}
              headingRef={headingRef}
              onClose={onClose}
              title={title}
            />
            {/* The scroll view takes the height left under the header, so only the body scrolls when the sheet reaches its cap. */}
            <ScrollView
              contentContainerClassName={BOTTOM_SHEET_CONTENT_CLASSES}
              keyboardShouldPersistTaps="handled"
              testID="bottom-sheet-body"
            >
              {children}
            </ScrollView>
          </Box>
        </Animated.View>
      </Box>
    </NativeModal>
  );
}
