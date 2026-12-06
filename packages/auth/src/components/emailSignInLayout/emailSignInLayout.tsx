import { Box, Icon, Pressable, Text, useResolvedThemeMode, useThemeColor } from '@repo/ui';
import { useState, type PropsWithChildren } from 'react';
import { ActivityIndicator, Animated, Platform, ScrollView } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { PRESS_DURATION_MS, PRESS_SCALE, REVEAL_DELAYS_MS } from '../entranceReveal/constants';
import { EntranceReveal } from '../entranceReveal/entranceReveal';

import { AuthCornerWash } from './authCornerWash';
import { InboxIllustration } from './inboxIllustration';

type EmailSignInLayoutProps = PropsWithChildren<{ onBack?: () => void }>;

/** Keeps the illustration in place between steps, with more room on wide screens. */
export function EmailSignInLayout({ children, onBack }: EmailSignInLayoutProps) {
  return (
    <Box className="flex-1 overflow-hidden bg-canvas">
      <AuthCornerWash />
      <ScrollView contentContainerClassName="grow" keyboardShouldPersistTaps="handled">
        <Box className="mx-auto w-full max-w-sm flex-1 px-6 pb-10 pt-7 lg:max-w-5xl lg:flex-row lg:items-center lg:justify-center lg:gap-12 lg:px-8 lg:py-10 xl:max-w-6xl xl:gap-32">
          <Box className="hidden w-114 lg:flex">
            <InboxIllustration />
          </Box>
          <Box className="hidden min-h-96 w-px self-center bg-input lg:flex" />
          <Box className="w-full max-w-sm lg:w-85.5">
            <EntranceReveal delayMs={REVEAL_DELAYS_MS.form}>
              {onBack ? (
                <Pressable
                  accessibilityLabel="Back"
                  className="mb-6 size-10 items-center justify-center rounded-full border border-border bg-card lg:hidden"
                  onPress={onBack}
                >
                  <Icon icon="chevronLeft" size={20} />
                </Pressable>
              ) : null}
              {children}
            </EntranceReveal>
          </Box>
        </Box>
      </ScrollView>
    </Box>
  );
}

type EmailAuthActionProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
};

/** Renders the full-width auth action: a primary fill in light mode, a white fill in dark mode, with a soft top sheen and the trailing arrow circle. */
export function EmailAuthAction({ label, onPress, disabled, busy }: EmailAuthActionProps) {
  const [pressScale] = useState(() => new Animated.Value(1));
  const mode = useResolvedThemeMode();
  const isDark = mode === 'dark';
  const sheenColor = useThemeColor(isDark ? 'canvas' : 'white');
  const arrowColor = useThemeColor(isDark ? 'primaryForeground' : 'textWhite');

  // Eases the action to a slightly smaller size while pressed, and back on release.
  function animatePress(toValue: number) {
    Animated.timing(pressScale, {
      toValue,
      duration: PRESS_DURATION_MS,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }

  return (
    <Animated.View style={{ transform: [{ scale: pressScale }] }}>
      <Pressable
        accessibilityLabel={label}
        accessibilityState={{ busy, disabled }}
        className={`h-12 items-center justify-center overflow-hidden rounded-md border border-input transition-colors duration-200 hover:bg-primary lg:h-11 ${isDark ? 'bg-white' : 'bg-primary'}`}
        dimWhenDisabled={false}
        disabled={disabled}
        onPress={onPress}
        onPressIn={() => animatePress(PRESS_SCALE)}
        onPressOut={() => animatePress(1)}
      >
        <Box className="absolute inset-0" aria-hidden>
          <Svg width="100%" height="100%" viewBox="0 0 100 44" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id="authActionSheen" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={sheenColor} stopOpacity={isDark ? 0.04 : 0.1} />
                <Stop offset="1" stopColor={sheenColor} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect width="100" height="44" fill="url(#authActionSheen)" />
          </Svg>
        </Box>
        <Text
          variant="labelLarge"
          className={`lg:text-label ${isDark ? 'text-primary-foreground' : 'text-white'}`}
        >
          {label}
        </Text>
        <Box
          className={`absolute right-2 size-8 items-center justify-center rounded-full ${isDark ? 'bg-primary-foreground/15' : 'bg-white/20'}`}
        >
          {busy ? (
            <ActivityIndicator color={arrowColor} />
          ) : (
            <Svg width={18} height={18} viewBox="0 0 24 24">
              <Path
                d="M4 12h15m-6-6 6 6-6 6"
                fill="none"
                stroke={arrowColor}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
          )}
        </Box>
      </Pressable>
    </Animated.View>
  );
}
