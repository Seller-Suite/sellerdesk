import { breakpoints } from '@repo/theme';
import { useWindowDimensions } from 'react-native';

// True from the xl breakpoint up, where the customer panel docks beside the thread; below it the panel is an overlay drawer.
export function useIsDockedLayout(): boolean {
  const { width } = useWindowDimensions();

  return width >= breakpoints.xl;
}
