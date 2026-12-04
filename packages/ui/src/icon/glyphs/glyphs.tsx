import Svg, { G, Path } from 'react-native-svg';

import {
  EYE_GLYPH_OFFSET_Y,
  EYE_GLYPH_PATHS,
  GLYPH_BOX_SIZE,
  GLYPH_DEFAULT_STROKE_WIDTH,
  MOON_GLYPH_OFFSET,
  MOON_GLYPH_PATH,
  SUN_GLYPH_OFFSET,
  SUN_GLYPH_PATHS,
} from './constants';
import type { IconGlyphProps } from '../types';

// Eye outline with pupil from the Figma password toggle; the outline is stroked in the caller's colour.
export function EyeGlyph({
  color,
  size,
  strokeWidth = GLYPH_DEFAULT_STROKE_WIDTH,
}: IconGlyphProps) {
  return (
    <Svg height={size} viewBox={`0 0 ${GLYPH_BOX_SIZE} ${GLYPH_BOX_SIZE}`} width={size}>
      <G transform={`translate(0 ${EYE_GLYPH_OFFSET_Y})`}>
        <Path
          d={EYE_GLYPH_PATHS[0]}
          fill="none"
          stroke={color}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={strokeWidth}
        />
        <Path d={EYE_GLYPH_PATHS[1]} fill="none" stroke={color} strokeWidth={strokeWidth} />
      </G>
    </Svg>
  );
}

// Sun glyph from the Figma theme toggle: a disc with eight short rays, drawn in the caller's colour.
export function SunGlyph({
  color,
  size,
  strokeWidth = GLYPH_DEFAULT_STROKE_WIDTH,
}: IconGlyphProps) {
  return (
    <Svg height={size} viewBox={`0 0 ${GLYPH_BOX_SIZE} ${GLYPH_BOX_SIZE}`} width={size}>
      <G transform={`translate(${SUN_GLYPH_OFFSET} ${SUN_GLYPH_OFFSET})`}>
        <Path
          d={SUN_GLYPH_PATHS[0]}
          fill="none"
          stroke={color}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={strokeWidth}
        />
        <Path d={SUN_GLYPH_PATHS[1]} fill="none" stroke={color} strokeWidth={strokeWidth} />
      </G>
    </Svg>
  );
}

// Crescent moon glyph from the Figma theme toggle, drawn in the caller's colour.
export function MoonGlyph({
  color,
  size,
  strokeWidth = GLYPH_DEFAULT_STROKE_WIDTH,
}: IconGlyphProps) {
  return (
    <Svg height={size} viewBox={`0 0 ${GLYPH_BOX_SIZE} ${GLYPH_BOX_SIZE}`} width={size}>
      <G transform={`translate(${MOON_GLYPH_OFFSET} ${MOON_GLYPH_OFFSET})`}>
        <Path
          d={MOON_GLYPH_PATH}
          fill="none"
          stroke={color}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={strokeWidth}
        />
      </G>
    </Svg>
  );
}
