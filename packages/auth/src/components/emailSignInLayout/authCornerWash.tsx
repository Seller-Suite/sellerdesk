import { Box, useThemeColor } from '@repo/ui';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';

import { CORNER_PATHS } from './constants';

type CornerShape = (typeof CORNER_PATHS)[keyof typeof CORNER_PATHS];

type CornerProps = {
  shape: CornerShape;
  id: string;
  from: 'canvas' | 'accent';
  to: 'canvas' | 'accent';
};

/** Fills one curved corner with a theme-token gradient that fades between the canvas and the accent surface. */
function Corner({ shape, id, from, to }: CornerProps) {
  const start = useThemeColor(from);
  const end = useThemeColor(to);
  return (
    <Svg height="100%" width="100%" viewBox={shape.viewBox} preserveAspectRatio="none">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0.3" x2="1" y2="0.8">
          <Stop offset="0" stopColor={start} />
          <Stop offset="1" stopColor={end} />
        </LinearGradient>
      </Defs>
      <Path d={shape.path} fill={`url(#${id})`} />
    </Svg>
  );
}

/** Draws the soft top-left and bottom-left corners behind the auth layout: small corners on desktop, larger sweeps on native widths. */
export function AuthCornerWash() {
  return (
    <Box className="pointer-events-none absolute inset-0" aria-hidden>
      <Box className="absolute left-0 top-0 h-54 w-full lg:h-38 lg:w-62">
        <Box className="h-full w-full lg:hidden">
          <Corner shape={CORNER_PATHS.nativeUpper} id="authUpperNative" from="canvas" to="accent" />
        </Box>
        <Box className="hidden h-full w-full lg:flex">
          <Corner shape={CORNER_PATHS.webUpper} id="authUpperWeb" from="canvas" to="accent" />
        </Box>
      </Box>
      <Box className="absolute bottom-0 left-0 h-37 w-54 lg:h-36 lg:w-60">
        <Box className="h-full w-full lg:hidden">
          <Corner shape={CORNER_PATHS.nativeLower} id="authLowerNative" from="accent" to="canvas" />
        </Box>
        <Box className="hidden h-full w-full lg:flex">
          <Corner shape={CORNER_PATHS.webLower} id="authLowerWeb" from="accent" to="canvas" />
        </Box>
      </Box>
    </Box>
  );
}
