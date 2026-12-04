import type { PlatformOSType } from 'react-native';

// Chooses the KeyboardAvoidingView behaviour: iOS pads the view, while Android relies on adjustResize.
export function resolveKeyboardBehavior(platform: PlatformOSType): 'padding' | undefined {
  return platform === 'ios' ? 'padding' : undefined;
}
