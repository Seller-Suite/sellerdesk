import { breakpoints } from '@repo/theme';
import { useWindowDimensions } from 'react-native';

// Use one phone layout below tablet width, including windows narrower than the 393px reference.
export function useScreenSize() {
  const { width } = useWindowDimensions();
  if (width >= breakpoints.lg) return 'laptop';
  if (width >= breakpoints.md) return 'tablet';
  return 'mobile';
}
