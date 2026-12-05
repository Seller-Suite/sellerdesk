import type { SocialProvider } from '@repo/contracts';
import Svg, { Path } from 'react-native-svg';

import {
  FACEBOOK_BLUE,
  FACEBOOK_PATH,
  GOOGLE_BLUE,
  GOOGLE_GREEN,
  GOOGLE_PATH_BLUE,
  GOOGLE_PATH_GREEN,
  GOOGLE_PATH_RED,
  GOOGLE_PATH_YELLOW,
  GOOGLE_RED,
  GOOGLE_YELLOW,
} from './constants';

export type ProviderLogoProps = {
  size?: number;
};

// Google "G" mark drawn with its four brand colours; decorative because the button label names the provider.
export function GoogleLogo({ size = 24 }: ProviderLogoProps) {
  return (
    <Svg height={size} viewBox="0 0 18 18" width={size}>
      <Path d={GOOGLE_PATH_BLUE} fill={GOOGLE_BLUE} />
      <Path d={GOOGLE_PATH_GREEN} fill={GOOGLE_GREEN} />
      <Path d={GOOGLE_PATH_YELLOW} fill={GOOGLE_YELLOW} />
      <Path d={GOOGLE_PATH_RED} fill={GOOGLE_RED} />
    </Svg>
  );
}

// Facebook "f" mark in its brand blue; decorative because the button label names the provider.
export function FacebookLogo({ size = 24 }: ProviderLogoProps) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path d={FACEBOOK_PATH} fill={FACEBOOK_BLUE} />
    </Svg>
  );
}

/** Logo component for each supported provider. */
export const SOCIAL_PROVIDER_LOGOS: Record<
  SocialProvider,
  (props: ProviderLogoProps) => React.JSX.Element
> = {
  google: GoogleLogo,
  facebook: FacebookLogo,
};
