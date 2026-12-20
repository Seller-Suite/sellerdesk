import {
  BUSINESS_CATEGORY_MAX_LENGTH,
  BUSINESS_CATEGORY_OPTIONS,
  BUSINESS_DESCRIPTION_MAX_LENGTH,
  BUSINESS_TAX_ID_MAX_LENGTH,
  BUSINESS_WEBSITE_MAX_LENGTH,
  createWorkspaceInputSchema,
} from '@repo/contracts';
import {
  Banner,
  Box,
  Button,
  FormField,
  Pressable,
  Screen,
  Text,
  TextInput,
  ThemeToggle,
  useIsWideLayout,
} from '@repo/ui';
import { useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Platform } from 'react-native';

import { Wordmark } from '../components/brandHeader';
import { toFieldValidation } from '../utils';

import { CollapsibleSection } from './components/collapsibleSection';
import { SelectField } from './components/selectField';
import { WelcomePanel } from './components/welcomePanel';
import { WORKSPACE_SETUP_COPY } from './constants';
import type {
  SelectName,
  WorkspaceSetupError,
  WorkspaceSetupScreenProps,
  WorkspaceSetupValues,
} from './types';
import {
  buildSetupDefaultValues,
  COUNTRY_OPTIONS,
  CURRENCY_OPTIONS,
  getDefaultCurrencyForCountry,
  hasAdditionalFieldError,
  listFieldErrors,
  toLabelOptions,
} from './utils';

const CATEGORY_OPTIONS = toLabelOptions(BUSINESS_CATEGORY_OPTIONS);
const fieldSchemas = createWorkspaceInputSchema.shape;

// Business setup screen shown once after a new account's first sign-in: name, category, country and currency, plus optional details.
// The app supplies the create action; the screen validates with the contract schema and shows server answers on the fields.
export function CreateWorkspaceScreen({
  initialCountry,
  onCreateWorkspace,
  onCreated,
  submitLabel = WORKSPACE_SETUP_COPY.submit,
  progress,
  headerActions,
}: WorkspaceSetupScreenProps) {
  const {
    control,
    formState: { isSubmitting },
    handleSubmit,
    setError,
    setValue,
  } = useForm<WorkspaceSetupValues>({
    defaultValues: buildSetupDefaultValues(initialCountry),
    mode: 'onTouched',
  });
  const [notice, setNotice] = useState<string>();
  const [isNetworkError, setIsNetworkError] = useState(false);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [openSelect, setOpenSelect] = useState<SelectName>();
  // Once the seller picks a currency themselves, changing the country no longer overwrites it.
  const isCurrencyChosenRef = useRef(false);
  const isWide = useIsWideLayout();

  // Closes any open list; used by the backdrop and when another field takes focus.
  function closeOpenSelect() {
    setOpenSelect(undefined);
  }

  // Stores the picked country and, unless the seller already chose a currency, switches to that country's usual one.
  function changeCountry(countryCode: string, onFieldChange: (value: string) => void) {
    onFieldChange(countryCode);
    const currency = getDefaultCurrencyForCountry(countryCode);
    if (currency !== undefined && !isCurrencyChosenRef.current) setValue('currency', currency);
  }

  // Stores the picked currency and stops the country from overwriting it.
  function changeCurrency(currency: string, onFieldChange: (value: string) => void) {
    isCurrencyChosenRef.current = true;
    onFieldChange(currency);
  }

  // Shows a failed create: field messages land on their fields, the rest in the banner, and the optional section opens if it holds an error.
  function showFailure(error: WorkspaceSetupError) {
    for (const [field, message] of listFieldErrors(error)) {
      setError(field, { type: 'server', message });
    }
    if (hasAdditionalFieldError(error)) setIsDetailsOpen(true);
    setIsNetworkError(error.isNetworkError === true);
    setNotice(error.message);
  }

  // Sends the trimmed form values; success hands control to the app, failure keeps every entry so the seller can retry.
  const submitSetup = handleSubmit(async (values) => {
    setNotice(undefined);
    setIsNetworkError(false);
    const result = await onCreateWorkspace({
      name: values.name.trim(),
      category: values.category.trim(),
      country: values.country,
      currency: values.currency,
      description: values.description,
      websiteUrl: values.websiteUrl,
      taxId: values.taxId,
      companyEmail: values.companyEmail,
    });
    if (result.ok) {
      onCreated?.();
      return;
    }
    showFailure(result.error);
  });

  const form = (
    <Box
      className="relative z-10 w-full gap-6 rounded-md border border-border bg-card p-4 lg:gap-8 lg:p-8 web:lg:p-4 web:lg:gap-5"
      onPointerDown={Platform.OS !== 'web' && openSelect ? closeOpenSelect : undefined}
      testID="workspace-setup-form"
    >
      <Text accessibilityRole="header" variant="heading" className="lg:text-display">
        {WORKSPACE_SETUP_COPY.heading}
      </Text>
      {notice ? <Banner tone="error">{notice}</Banner> : null}
      <Box className="w-full gap-4 lg:gap-6">
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <FormField
              error={fieldState.error?.message}
              label={WORKSPACE_SETUP_COPY.nameLabel}
              labelVariant="label"
              required
            >
              <TextInput
                onFocus={closeOpenSelect}
                variant="form"
                autoCapitalize="words"
                autoComplete="organization"
                editable={!isSubmitting}
                onBlur={field.onBlur}
                onChangeText={field.onChange}
                placeholder={WORKSPACE_SETUP_COPY.namePlaceholder}
                returnKeyType="next"
                value={field.value}
              />
            </FormField>
          )}
          rules={{ validate: (value) => toFieldValidation(fieldSchemas.name.safeParse(value)) }}
        />
        <Controller
          control={control}
          name="category"
          render={({ field, fieldState }) => (
            <SelectField
              customOptionLabel={(typedText) =>
                `Add “${typedText.slice(0, BUSINESS_CATEGORY_MAX_LENGTH)}”`
              }
              disabled={isSubmitting}
              error={fieldState.error?.message}
              isOpen={openSelect === 'category'}
              label={WORKSPACE_SETUP_COPY.categoryLabel}
              required
              noMatchesLabel={WORKSPACE_SETUP_COPY.noMatches}
              onBlur={field.onBlur}
              onChange={field.onChange}
              onOpenChange={(isOpen) => setOpenSelect(isOpen ? 'category' : undefined)}
              options={CATEGORY_OPTIONS}
              searchMaxLength={BUSINESS_CATEGORY_MAX_LENGTH}
              placeholder={WORKSPACE_SETUP_COPY.categoryPlaceholder}
              searchPlaceholder={WORKSPACE_SETUP_COPY.categorySearchPlaceholder}
              testID="workspace-setup-category"
              value={field.value}
            />
          )}
          rules={{ validate: (value) => toFieldValidation(fieldSchemas.category.safeParse(value)) }}
        />
        <Box className={isWide ? 'w-full flex-row items-start gap-4' : 'w-full flex-col gap-4'}>
          <Box className={isWide ? 'min-w-0 flex-1' : 'w-full'}>
            <Controller
              control={control}
              name="country"
              render={({ field, fieldState }) => (
                <SelectField
                  disabled={isSubmitting}
                  error={fieldState.error?.message}
                  isOpen={openSelect === 'country'}
                  label={WORKSPACE_SETUP_COPY.countryLabel}
                  required
                  noMatchesLabel={WORKSPACE_SETUP_COPY.noMatches}
                  onBlur={field.onBlur}
                  onChange={(countryCode) => changeCountry(countryCode, field.onChange)}
                  onOpenChange={(isOpen) => setOpenSelect(isOpen ? 'country' : undefined)}
                  options={COUNTRY_OPTIONS}
                  placeholder={WORKSPACE_SETUP_COPY.countryPlaceholder}
                  searchPlaceholder={WORKSPACE_SETUP_COPY.countrySearchPlaceholder}
                  testID="workspace-setup-country"
                  value={field.value}
                />
              )}
              rules={{
                validate: (value) => toFieldValidation(fieldSchemas.country.safeParse(value)),
              }}
            />
          </Box>
          <Box className={isWide ? 'min-w-0 flex-1' : 'w-full'}>
            <Controller
              control={control}
              name="currency"
              render={({ field, fieldState }) => (
                <SelectField
                  disabled={isSubmitting}
                  error={fieldState.error?.message}
                  isOpen={openSelect === 'currency'}
                  label={WORKSPACE_SETUP_COPY.currencyLabel}
                  required
                  noMatchesLabel={WORKSPACE_SETUP_COPY.noMatches}
                  onBlur={field.onBlur}
                  onChange={(currency) => changeCurrency(currency, field.onChange)}
                  onOpenChange={(isOpen) => setOpenSelect(isOpen ? 'currency' : undefined)}
                  options={CURRENCY_OPTIONS}
                  placeholder={WORKSPACE_SETUP_COPY.currencyPlaceholder}
                  searchPlaceholder={WORKSPACE_SETUP_COPY.currencySearchPlaceholder}
                  testID="workspace-setup-currency"
                  value={field.value}
                />
              )}
              rules={{
                validate: (value) => toFieldValidation(fieldSchemas.currency.safeParse(value)),
              }}
            />
          </Box>
        </Box>
        <CollapsibleSection
          isOpen={isDetailsOpen}
          onToggle={() => setIsDetailsOpen((open) => !open)}
          testID="workspace-setup-details"
          title={WORKSPACE_SETUP_COPY.additionalDetails}
        >
          <Controller
            control={control}
            name="description"
            render={({ field, fieldState }) => (
              <FormField
                error={fieldState.error?.message}
                label={WORKSPACE_SETUP_COPY.descriptionLabel}
                labelVariant="label"
              >
                <TextInput
                  onFocus={closeOpenSelect}
                  variant="form"
                  editable={!isSubmitting}
                  maxLength={BUSINESS_DESCRIPTION_MAX_LENGTH}
                  onBlur={field.onBlur}
                  onChangeText={field.onChange}
                  placeholder={WORKSPACE_SETUP_COPY.descriptionPlaceholder}
                  value={field.value}
                />
              </FormField>
            )}
            rules={{
              validate: (value) => toFieldValidation(fieldSchemas.description.safeParse(value)),
            }}
          />
          <Controller
            control={control}
            name="websiteUrl"
            render={({ field, fieldState }) => (
              <FormField
                error={fieldState.error?.message}
                label={WORKSPACE_SETUP_COPY.websiteLabel}
                labelVariant="label"
              >
                <TextInput
                  onFocus={closeOpenSelect}
                  variant="form"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!isSubmitting}
                  keyboardType="url"
                  maxLength={BUSINESS_WEBSITE_MAX_LENGTH}
                  onBlur={field.onBlur}
                  onChangeText={field.onChange}
                  placeholder={WORKSPACE_SETUP_COPY.websitePlaceholder}
                  value={field.value}
                />
              </FormField>
            )}
            rules={{
              validate: (value) => toFieldValidation(fieldSchemas.websiteUrl.safeParse(value)),
            }}
          />
          <Controller
            control={control}
            name="taxId"
            render={({ field, fieldState }) => (
              <FormField
                error={fieldState.error?.message}
                label={WORKSPACE_SETUP_COPY.taxIdLabel}
                labelVariant="label"
              >
                <TextInput
                  onFocus={closeOpenSelect}
                  variant="form"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!isSubmitting}
                  maxLength={BUSINESS_TAX_ID_MAX_LENGTH}
                  onBlur={field.onBlur}
                  onChangeText={field.onChange}
                  placeholder={WORKSPACE_SETUP_COPY.taxIdPlaceholder}
                  value={field.value}
                />
              </FormField>
            )}
            rules={{
              validate: (value) => toFieldValidation(fieldSchemas.taxId.safeParse(value)),
            }}
          />
          <Controller
            control={control}
            name="companyEmail"
            render={({ field, fieldState }) => (
              <FormField
                error={fieldState.error?.message}
                label={WORKSPACE_SETUP_COPY.companyEmailLabel}
                labelVariant="label"
              >
                <TextInput
                  onFocus={closeOpenSelect}
                  variant="form"
                  autoCapitalize="none"
                  autoComplete="email"
                  autoCorrect={false}
                  editable={!isSubmitting}
                  keyboardType="email-address"
                  onBlur={field.onBlur}
                  onChangeText={field.onChange}
                  placeholder={WORKSPACE_SETUP_COPY.companyEmailPlaceholder}
                  value={field.value}
                />
              </FormField>
            )}
            rules={{
              validate: (value) => toFieldValidation(fieldSchemas.companyEmail.safeParse(value)),
            }}
          />
        </CollapsibleSection>
      </Box>
      <Button
        disabled={isSubmitting}
        label={isNetworkError ? WORKSPACE_SETUP_COPY.retry : submitLabel}
        loading={isSubmitting}
        onPress={submitSetup}
      />
    </Box>
  );

  // Transparent layer under the form while a list is open; pressing it closes the list. The form sits above it (z-10).
  const backdrop =
    Platform.OS !== 'web' && openSelect ? (
      <Pressable
        accessibilityElementsHidden
        accessibilityLabel="Close list"
        accessibilityRole="none"
        className="absolute -inset-8 z-[5]"
        dimWhenDisabled={false}
        importantForAccessibility="no-hide-descendants"
        onPress={closeOpenSelect}
        tabIndex={-1}
        testID="workspace-setup-backdrop"
      />
    ) : null;

  return (
    <Screen contentContainerClassName="p-4 lg:p-8 web:lg:p-6" testID="workspace-setup-screen">
      {isWide ? (
        <Box className="mx-auto w-full max-w-7xl flex-1 gap-6" testID="workspace-setup-wide">
          {backdrop}
          <Box className="flex-row items-center justify-between">
            <Wordmark />
            {headerActions ?? (progress ? <ThemeToggle /> : null)}
          </Box>
          {progress}
          <Box className="w-full flex-row items-center gap-6 xl:gap-12">
            <Box className="w-[46%] max-w-[600px] gap-8 self-stretch">
              <WelcomePanel isWide />
              <Text className="text-muted-foreground" variant="caption">
                {WORKSPACE_SETUP_COPY.footer}
              </Text>
            </Box>
            <Box className="z-10 min-w-0 flex-1">{form}</Box>
          </Box>
        </Box>
      ) : (
        <Box className="w-full gap-6" testID="workspace-setup-narrow">
          {backdrop}
          <Box className="flex-row items-center justify-between">
            <Wordmark />
            {headerActions ?? (progress ? <ThemeToggle /> : null)}
          </Box>
          {progress}
          <WelcomePanel isWide={false} />
          {form}
        </Box>
      )}
    </Screen>
  );
}
