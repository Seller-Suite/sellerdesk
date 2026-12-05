// Page body: grows to fill the container below lg and centres the row vertically; at lg it fills the space between the header and the legal footer and centres the row in it.
export const AUTH_LAYOUT_BODY_CLASSES = 'w-full grow justify-center lg:flex-1 lg:justify-center';

// Desktop pages reserve 24px below the header and before the footer, with 32px outer side and bottom insets.
export const AUTH_LAYOUT_CONTENT_CLASSES = 'grow lg:gap-6 lg:px-8 lg:pt-6 lg:pb-8';

// Max form widths from the Figma web frames: 536px for wide forms and 400px for narrow ones.
export const AUTH_FORM_WIDTH_CLASSES = {
  wide: 'w-full max-w-[536px]',
  narrow: 'w-full max-w-[400px]',
} as const;
