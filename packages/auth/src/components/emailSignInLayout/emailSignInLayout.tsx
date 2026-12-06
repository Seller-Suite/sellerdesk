import { Box, Icon, Pressable, Text, useResolvedThemeMode, useThemeColor } from '@repo/ui';
import type { PropsWithChildren } from 'react';
import { ActivityIndicator, ScrollView } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { AuthCornerWash } from './authCornerWash';
import { BRAND_GRADIENT } from './constants';
import { InboxIllustration } from './inboxIllustration';

type EmailSignInLayoutProps = PropsWithChildren<{ onBack?: () => void }>;

/** Keeps the inbox illustration and wordmark in place beside the form so only the children change between steps. */
export function EmailSignInLayout({ children, onBack }: EmailSignInLayoutProps) {
  return (
    <Box className="flex-1 overflow-hidden bg-canvas">
      <AuthCornerWash />
      <ScrollView contentContainerClassName="grow" keyboardShouldPersistTaps="handled">
        <Box className="mx-auto w-full max-w-sm flex-1 px-6 pb-10 pt-7 lg:max-w-5xl lg:flex-row lg:items-center lg:justify-center lg:gap-12 lg:px-8 lg:py-10">
          <Box className="hidden w-97 lg:flex">
            <InboxIllustration />
          </Box>
          <Box className="hidden min-h-78 w-px self-center bg-input lg:flex" />
          <Box className="w-full max-w-sm lg:w-85.5">
            <Box className="h-16 lg:hidden">
              {onBack ? (
                <Pressable
                  accessibilityLabel="Back"
                  className="size-10 items-center justify-center rounded-full border border-border bg-card"
                  onPress={onBack}
                >
                  <Icon icon="chevronLeft" size={20} />
                </Pressable>
              ) : null}
            </Box>
            <Box className="gap-5">
              <EmailAuthWordmark />
              {children}
            </Box>
          </Box>
        </Box>
      </ScrollView>
    </Box>
  );
}

/** Draws the gradient shopping bag mark and SellerDesk wordmark from the auth frames. */
function EmailAuthWordmark() {
  return (
    <Box className="flex-row items-center gap-3">
      <Box className="size-8 items-center justify-center overflow-hidden rounded-sm lg:size-7">
        <Box className="absolute inset-0">
          <Svg width="100%" height="100%" viewBox="0 0 28 28">
            <Defs>
              <LinearGradient id="authBrand" x2="1" y2="1">
                <Stop offset="0" stopColor={BRAND_GRADIENT[0]} />
                <Stop offset="1" stopColor={BRAND_GRADIENT[1]} />
              </LinearGradient>
            </Defs>
            <Rect width="28" height="28" fill="url(#authBrand)" />
            <Path
              d="M8.5 10.5h11l1 11h-13zM11.5 13V9a2.5 2.5 0 0 1 5 0v4"
              stroke="white"
              strokeWidth="1.2"
              fill="none"
              strokeLinejoin="round"
            />
          </Svg>
        </Box>
      </Box>
      <Text variant="title" className="text-foreground">
        SellerDesk
      </Text>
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
  const mode = useResolvedThemeMode();
  const isDark = mode === 'dark';
  const sheenColor = useThemeColor(isDark ? 'canvas' : 'white');
  const arrowColor = useThemeColor(isDark ? 'primaryForeground' : 'textWhite');

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled }}
      className={`h-12 items-center justify-center overflow-hidden rounded-md border border-input lg:h-11 ${isDark ? 'bg-white' : 'bg-primary'}`}
      dimWhenDisabled={false}
      disabled={disabled}
      onPress={onPress}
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
  );
}
