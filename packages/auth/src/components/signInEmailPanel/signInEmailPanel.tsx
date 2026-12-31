import { emailAddressSchema, socialProviders, type SocialProvider } from '@repo/contracts';
import { Banner, Box, Icon, Pressable, Text, TextInput } from '@repo/ui';
import { Controller } from 'react-hook-form';

import { HEADING_FONT_STYLE, SIGN_IN_COPY } from '../../screens/constants';
import type { SignInEmailPanelProps } from '../../types';
import { toFieldValidation } from '../../utils';
import { EmailAuthAction } from '../emailSignInLayout/emailSignInLayout';
import { SOCIAL_PROVIDER_LABELS } from '../socialSignInRow/constants';
import { SOCIAL_PROVIDER_LOGOS } from '../socialSignInRow/providerLogos';

/** Shows the email step with the address field, send-code action and social providers. */
export function SignInEmailPanel({
  autoFocusEmail = false,
  bannerMessage,
  control,
  isSubmitBlocked,
  isSubmitting,
  onEmailEdit,
  onSelectProvider,
  onSendCode,
  pendingProvider,
}: SignInEmailPanelProps) {
  return (
    <Box className="gap-8 lg:gap-5">
      <Box className="gap-3.5 lg:gap-2">
        <Text
          accessibilityRole="header"
          variant="display"
          className="text-foreground"
          style={HEADING_FONT_STYLE}
        >
          {SIGN_IN_COPY.heading}
        </Text>
        <Text variant="bodyCompact" className="text-foreground">
          {SIGN_IN_COPY.description}
        </Text>
      </Box>
      {bannerMessage ? <Banner tone="error">{bannerMessage}</Banner> : null}
      <Controller
        control={control}
        name="email"
        render={({ field, fieldState }) => (
          <Box className="gap-2">
            <Box className="relative">
              <TextInput
                accessibilityLabel={SIGN_IN_COPY.emailLabel}
                autoCapitalize="none"
                autoFocus={autoFocusEmail}
                autoComplete="email"
                autoCorrect={false}
                className="h-12 rounded-md pl-12 lg:h-11 lg:text-label"
                editable={!isSubmitBlocked}
                inputMode="email"
                invalid={Boolean(fieldState.error)}
                keyboardType="email-address"
                onBlur={field.onBlur}
                onChangeText={(value) => {
                  if (onEmailEdit?.() ?? true) field.onChange(value);
                }}
                onSubmitEditing={isSubmitBlocked ? undefined : onSendCode}
                placeholder={SIGN_IN_COPY.emailPlaceholder}
                returnKeyType="go"
                textContentType="emailAddress"
                value={field.value}
                variant="form"
              />
              <Box
                className="pointer-events-none absolute bottom-0 left-4 top-0 justify-center"
                aria-hidden
              >
                <Icon icon="mail" size={20} />
              </Box>
            </Box>
            {fieldState.error ? (
              <Text accessibilityRole="alert" variant="caption" className="text-destructive">
                {fieldState.error.message}
              </Text>
            ) : null}
          </Box>
        )}
        rules={{ validate: (value) => toFieldValidation(emailAddressSchema.safeParse(value)) }}
      />
      <EmailAuthAction
        disabled={isSubmitBlocked}
        busy={isSubmitting}
        label={SIGN_IN_COPY.sendCode}
        onPress={onSendCode}
      />
      <Box className="flex-row items-center gap-4 lg:my-2.5">
        <Box className="h-px flex-1 bg-input" />
        <Text variant="caption" className="tracking-widest text-foreground">
          {SIGN_IN_COPY.socialDivider}
        </Text>
        <Box className="h-px flex-1 bg-input" />
      </Box>
      <Box className="flex-row justify-center gap-9 lg:gap-4">
        {socialProviders.map((provider: SocialProvider) => {
          const Logo = SOCIAL_PROVIDER_LOGOS[provider];
          return (
            <Pressable
              key={provider}
              accessibilityLabel={`Continue with ${SOCIAL_PROVIDER_LABELS[provider]}`}
              accessibilityState={{ busy: pendingProvider === provider }}
              className="size-15 flex-row items-center justify-center gap-2 rounded-full border border-input bg-card transition-colors duration-200 hover:bg-muted lg:h-10 lg:flex-1 lg:rounded-md"
              disabled={isSubmitBlocked}
              onPress={() => onSelectProvider(provider)}
            >
              <Logo size={22} />
              <Text variant="caption" className="hidden text-foreground lg:flex">
                {SOCIAL_PROVIDER_LABELS[provider]}
              </Text>
            </Pressable>
          );
        })}
      </Box>
    </Box>
  );
}
