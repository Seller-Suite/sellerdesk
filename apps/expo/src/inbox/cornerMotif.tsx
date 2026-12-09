import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { CORNER_MOTIF_OPACITY } from './constants';
import { resolveCornerMotif } from './utils';

export type CornerMotifProps = {
  color: string;
  isWide: boolean;
};

// Decorative corner of a channel card: three overlapping translucent circles in the channel's brand colour, hidden from assistive technology.
export function CornerMotif({ color, isWide }: CornerMotifProps) {
  const { width, height, radius, circles } = resolveCornerMotif(isWide);

  return (
    <View
      accessibilityElementsHidden
      className="absolute -right-px -top-px"
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    >
      <Svg height={height} viewBox={`0 0 ${width} ${height}`} width={width}>
        {circles.map(({ cx, cy }) => (
          <Circle
            cx={cx}
            cy={cy}
            fill={color}
            fillOpacity={CORNER_MOTIF_OPACITY}
            key={`${cx}-${cy}`}
            r={radius}
          />
        ))}
      </Svg>
    </View>
  );
}
