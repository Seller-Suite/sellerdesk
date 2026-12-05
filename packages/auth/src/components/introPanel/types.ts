import type { AuthArtworkKey } from '../authArtwork';

/** Which artwork the intro shows: composed placeholders, or an exported inbox preview keyed by AuthArtworkKey. */
export type IntroArtworkVariant =
  'inboxPreview' | 'chatToOrder' | 'inboxSearchPreview' | 'smarterFilteringPreview';

/** One benefit line at the foot of the intro: a bold title and a short supporting sentence. */
export type IntroBenefit = {
  title: string;
  body: string;
};

/** Copy and composed placeholder artwork for the intro panel beside the form on desktop widths. */
export type IntroCopyContent = {
  eyebrow?: string;
  heading: string;
  body?: string;
  benefit?: IntroBenefit;
  artwork: IntroArtworkVariant;
};

/** An intro whose copy is part of one exported image, such as the sign-in panel; label is the visible copy announced to assistive technology. */
export type IntroImageContent = {
  image: AuthArtworkKey;
  label: string;
};

/** Intro content: composed copy with placeholder artwork, or a single exported image. */
export type IntroPanelContent = IntroCopyContent | IntroImageContent;
