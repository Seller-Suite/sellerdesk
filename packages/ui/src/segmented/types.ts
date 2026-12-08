// One tab in a segmented control: a stable key, the visible label and an optional count shown as a badge.
export type SegmentedItem = {
  count?: number;
  key: string;
  label: string;
};

// Keydown event as react-native-web forwards it; preventDefault is optional because native events and tests may omit it.
export type SegmentedKeyDownEvent = {
  nativeEvent: { key: string };
  preventDefault?: () => void;
};

// Keyboard props that the React Native Pressable typings omit but react-native-web forwards to the DOM.
export type SegmentedTabKeyboardProps = {
  onKeyDown: (event: SegmentedKeyDownEvent) => void;
  tabIndex: 0 | -1 | undefined;
};
