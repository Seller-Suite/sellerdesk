import { useId } from 'react';
import Svg, { Circle, Defs, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import { BRAND_INK } from './constants';

type ChannelIconProps = { size: number };

// Draws the green chat bubble and white handset at the requested size.
export function WhatsAppIcon({ size }: ChannelIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Path fill={BRAND_INK.whatsapp} d="M5 95 11.5 72A46 46 0 1 1 28 88.5Z" />
      <Path
        fill={BRAND_INK.white}
        d="M37 25C36 22 34 22 32 22H30C28 22 26 23 24 26C18 33 20 42 26 51C33 62 44 71 57 75C66 78 74 75 77 68L78 63Q78 61 75 60L63 54Q60 53 58 56L53 62Q52 63 49 62C40 58 35 52 32 46Q31 44 33 42L39 35Q40 34 39 31Z"
        transform="translate(5 3) scale(0.92)"
      />
    </Svg>
  );
}

// Keeps the camera outline, lens and dot on one continuous gradient.
export function InstagramIcon({ size }: ChannelIconProps) {
  const gradientId = 'instagram' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const ink = 'url(#' + gradientId + ')';
  const [yellow, orange, pink, magenta, violet] = BRAND_INK.instagram;
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Defs>
        <RadialGradient id={gradientId} gradientUnits="userSpaceOnUse" cx="23" cy="99" r="105">
          <Stop offset="0" stopColor={yellow} />
          <Stop offset="0.25" stopColor={orange} />
          <Stop offset="0.54" stopColor={pink} />
          <Stop offset="0.78" stopColor={magenta} />
          <Stop offset="1" stopColor={violet} />
        </RadialGradient>
      </Defs>
      <Rect x="8" y="8" width="84" height="84" rx="23" stroke={ink} strokeWidth="8.5" fill="none" />
      <Circle cx="50" cy="50" r="19.5" stroke={ink} strokeWidth="8.5" fill="none" />
      <Circle cx="75" cy="25" r="5.6" fill={ink} />
    </Svg>
  );
}

// Draws the blue Messenger bubble with its lightning mark.
export function MessengerIcon({ size }: ChannelIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Path
        fill={BRAND_INK.messenger}
        d="M50 4C24 4 4 23 4 48C4 62 10 73 21 81L20 95Q20 97 22 96L35 89Q42 92 50 92C76 92 96 73 96 48S76 4 50 4Z"
      />
      <Path fill={BRAND_INK.white} d="M20 62 44 34 57 47 80 34 56 62 43 49Z" />
    </Svg>
  );
}
