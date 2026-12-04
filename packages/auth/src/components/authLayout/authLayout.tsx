import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Screen } from '@repo/ui';

import { IntroPanel, type IntroPanelContent } from '../introPanel';
import { LegalFooter } from '../legalFooter';

import {
  AUTH_FORM_WIDTH_CLASSES,
  AUTH_LAYOUT_BODY_CLASSES,
  AUTH_LAYOUT_CONTENT_CLASSES,
} from './constants';
import type { AuthFormWidth, AuthLayoutGeometry } from './types';

export type AuthLayoutProps = {
  children: ReactNode;
  formWidth?: AuthFormWidth;
  /** standard (default) keeps the sign-in geometry; copyPanel uses the Figma 600px copy panel. */
  geometry?: AuthLayoutGeometry;
  intro: IntroPanelContent;
};

// Shared auth page body: the intro beside the form at lg, and the form centred vertically below lg with the legal footer at lg.
// The page paints nothing itself; geometry="copyPanel" selects the recovery-style 600px copy panel with a 728px form column.
export function AuthLayout({
  children,
  formWidth = 'narrow',
  geometry = 'standard',
  intro,
}: AuthLayoutProps) {
  const isCopyPanel = geometry === 'copyPanel';
  const matchFormHeight = !isCopyPanel && 'image' in intro;
  const introClasses = isCopyPanel
    ? 'hidden lg:flex lg:w-[648px] lg:shrink-0 lg:pr-12'
    : 'hidden lg:flex lg:w-[52%] lg:max-w-[736px]';

  return (
    <Screen contentContainerClassName={AUTH_LAYOUT_CONTENT_CLASSES} plain>
      <View className={AUTH_LAYOUT_BODY_CLASSES} testID="auth-layout-body">
        <View
          className={
            isCopyPanel
              ? 'w-full flex-col lg:flex-1 lg:flex-row lg:items-stretch lg:gap-0'
              : 'w-full flex-col gap-8 lg:flex-row lg:items-center lg:gap-2'
          }
        >
          <View
            className={matchFormHeight ? `${introClasses} lg:self-stretch` : introClasses}
            testID="auth-layout-intro"
          >
            <IntroPanel
              content={intro}
              fillHeight={isCopyPanel || matchFormHeight}
              stretchImage={matchFormHeight}
            />
          </View>
          <View
            className={
              isCopyPanel
                ? 'w-full items-center px-6 py-6 lg:flex-1 lg:justify-center lg:gap-0 lg:px-0 lg:pt-0 lg:pb-0'
                : 'w-full items-center px-7 py-6 lg:flex-1 lg:justify-center lg:gap-0 lg:px-0 lg:pt-0 lg:pb-0'
            }
            testID="auth-layout-form"
          >
            <View className={AUTH_FORM_WIDTH_CLASSES[formWidth]} testID="auth-layout-form-width">
              {children}
            </View>
          </View>
        </View>
      </View>
      <LegalFooter />
    </Screen>
  );
}
