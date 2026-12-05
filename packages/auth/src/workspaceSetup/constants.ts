import { DEFAULT_BUSINESS_COUNTRY, DEFAULT_BUSINESS_CURRENCY } from '@repo/contracts';

import type { WorkspaceSetupField, WorkspaceSetupValues } from './types';

// Visible copy for the business setup screen, taken from the Figma "Set up your business" frames.
export const WORKSPACE_SETUP_COPY = {
  brandName: 'SellerDesk',
  welcomeHeading: 'Welcome to SellerDesk!',
  welcomeBody:
    'Set up your business in a few steps and start managing your orders, customers, and more—all in one place.',
  illustrationLabel: 'A storefront with a shopping cart, a shopping bag and parcels',
  heading: 'Set up your business',
  nameLabel: 'Business name',
  namePlaceholder: 'The Linen Boutique',
  categoryLabel: 'Category',
  categoryPlaceholder: 'Select a category',
  categorySearchPlaceholder: 'Search or type a category',
  countryLabel: 'Country',
  countryPlaceholder: 'Select a country',
  countrySearchPlaceholder: 'Search countries',
  currencyLabel: 'Currency',
  currencyPlaceholder: 'Select a currency',
  currencySearchPlaceholder: 'Search currencies',
  noMatches: 'No matches found.',
  additionalDetails: 'Additional details (optional)',
  descriptionLabel: 'Description',
  descriptionPlaceholder: 'What do you sell?',
  websiteLabel: 'Website URL',
  websitePlaceholder: 'https://example.com',
  taxIdLabel: 'Tax ID',
  taxIdPlaceholder: 'GSTIN or other tax number',
  companyEmailLabel: 'Company email',
  companyEmailPlaceholder: 'hello@example.com',
  submit: 'Create business',
  retry: 'Try again',
  footer: '© 2026 SellerDesk',
} as const;

// Form values before the seller has typed anything; country and currency start at the launch market.
export const WORKSPACE_SETUP_DEFAULT_VALUES: WorkspaceSetupValues = {
  name: '',
  category: '',
  country: DEFAULT_BUSINESS_COUNTRY,
  currency: DEFAULT_BUSINESS_CURRENCY,
  description: '',
  websiteUrl: '',
  taxId: '',
  companyEmail: '',
};

// The optional fields live inside the collapsible section, so an error on one of them opens it.
export const WORKSPACE_SETUP_ADDITIONAL_FIELDS: readonly WorkspaceSetupField[] = [
  'description',
  'websiteUrl',
  'taxId',
  'companyEmail',
];

// Maximum height of an open option list, so a long list scrolls instead of stretching the page.
export const SELECT_LIST_MAX_HEIGHT_CLASS = 'max-h-60';

// Code point of the regional indicator letter A; adding a letter's offset builds the flag emoji of a country code.
export const REGIONAL_INDICATOR_A = 0x1f1e6;

// The illustration fills its sized wrapper; a className width does not reach the native Image on web, so the fill is a style.
export const ILLUSTRATION_FILL_STYLE = { width: '100%', height: '100%' } as const;

// Wide layout: the form card sits at a fixed offset beside the welcome panel (roughly centred against the 700px welcome panel),
// so opening a list grows the card downward instead of moving the card and the panel.
export const WORKSPACE_SETUP_FORM_COLUMN_CLASSES = 'z-10 min-w-0 flex-1 pt-[168px]';
