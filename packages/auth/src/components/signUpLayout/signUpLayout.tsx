import { Screen } from '@repo/ui';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { AUTH_LAYOUT_BODY_CLASSES, AUTH_LAYOUT_CONTENT_CLASSES } from '../authLayout/constants';
import { LegalFooter } from '../legalFooter';

import { SignUpIntroPanel } from './signUpIntroPanel';
import type { SignUpIntroContent } from './types';

export type SignUpLayoutProps = {
  children: ReactNode;
  intro: SignUpIntroContent;
};

// Sign-up page body: at lg the intro panel sits beside the form; below lg the form is centred vertically in the page.
// The page paints nothing itself; the (auth) route paints the canvas and the brand header.
export function SignUpLayout({ children, intro }: SignUpLayoutProps) {
  return (
    <Screen contentContainerClassName={AUTH_LAYOUT_CONTENT_CLASSES} plain>
      <View className={AUTH_LAYOUT_BODY_CLASSES} testID="sign-up-layout-body">
        <View className="w-full flex-col lg:flex-none lg:flex-row lg:items-stretch lg:gap-6 xl:gap-12">
          <View className="hidden lg:flex lg:w-[46%] lg:max-w-[600px]">
            <SignUpIntroPanel content={intro} />
          </View>
          <View
            className="w-full px-6 pt-6 pb-6 lg:flex-1 lg:items-center lg:justify-center lg:px-0 lg:pt-0 lg:pb-0 xl:px-8"
            testID="sign-up-form-column"
          >
            <View className="w-full lg:max-w-[536px]">{children}</View>
          </View>
        </View>
      </View>
      <LegalFooter />
    </Screen>
  );
}
