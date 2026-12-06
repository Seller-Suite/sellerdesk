/** Regular-weight font for the large headings; the display variant is bold, so the AUTH 2.0 weight is set by style, which always wins over variant classes. The family name is the regular entry of fontFamilies in @repo/theme. */
export const HEADING_FONT_STYLE = { fontFamily: 'Inter_400Regular' } as const;

/** Copy for the shared email-code entry flow. */
export const SIGN_IN_COPY = {
  heading: 'Welcome back',
  description: 'Enter your email to receive a sign-in code.',
  emailLabel: 'Email address',
  emailPlaceholder: 'you@example.com',
  sendCode: 'Send sign-in code',
  socialDivider: 'OR CONTINUE WITH',
  changeEmail: 'Change email',
  resendCode: 'Resend code',
  codeHeading: 'Check your email',
  codeDescription: 'We sent a 6-digit code to ',
  submitCode: 'Verify and sign in',
  incorrect: 'Check the 6 digits and try again. Use the latest code we sent.',
  expired: 'Your code has expired. Request a new one.',
} as const;

/** Steps of the sign-in page in forward order; the panel slides toward the later step. */
export const SIGN_IN_STEPS = ['email', 'code'] as const;
