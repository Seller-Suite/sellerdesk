import { breakpoints } from '@repo/theme';
import { useWindowDimensions } from 'react-native';

// True from the lg breakpoint up, where the desktop layout applies; used where copy or structure differs by width, not just styling.
export function useIsWideLayout(): boolean {
  const { width } = useWindowDimensions();

  return width >= breakpoints.lg;
}
