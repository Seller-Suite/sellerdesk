import { Box, Text } from '@repo/ui';

/** Identifies the current step without introducing a second onboarding route. */
export function OnboardingProgress({ step }: { step: 1 | 2 }) {
  return (
    <Box className="flex-row items-center justify-center gap-3">
      <Text variant="caption" className={step === 1 ? 'font-semibold' : 'text-muted-foreground'}>
        {step === 1 ? '1' : '✓'} Set up your business
      </Text>
      <Box className="h-px w-6 bg-border lg:w-24" />
      <Text variant="caption" className={step === 2 ? 'font-semibold' : 'text-muted-foreground'}>
        2 Review your plan
      </Text>
    </Box>
  );
}
