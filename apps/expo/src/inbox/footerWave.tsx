import { useThemeColor } from '@repo/ui';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { FOOTER_WAVE_OPACITY } from './constants';
import { resolveFooterWave } from './utils';

export type FooterWaveProps = {
  isWide: boolean;
};

// Decorative lavender wave along the bottom of the screen; it takes the accent colour of the current mode and ignores touches.
export function FooterWave({ isWide }: FooterWaveProps) {
  const fill = useThemeColor('accent');
  const { width, height, path } = resolveFooterWave(isWide);

  return (
    <View
      accessibilityElementsHidden
      className={
        isWide
          ? 'absolute inset-x-0 bottom-0 web:left-2 web:right-6 web:bottom-6 web:max-h-32'
          : 'absolute inset-x-0 bottom-0'
      }
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ height }}
    >
      <Svg height="100%" preserveAspectRatio="none" viewBox={`0 0 ${width} ${height}`} width="100%">
        <Path d={path} fill={fill} fillOpacity={FOOTER_WAVE_OPACITY} />
      </Svg>
    </View>
  );
}
