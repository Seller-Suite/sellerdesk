import { Box, Icon, Text } from '@repo/ui';

import { ONBOARDING_STEP_LABELS } from './constants';

type OnboardingStep = 1 | 2;
type StepState = 'completed' | 'current' | 'upcoming';

// Circle fill and outline per step state, as in the Figma progress area.
const MARKER_CLASSES: Record<StepState, string> = {
  current: 'border-primary bg-primary',
  completed: 'border-primary bg-card',
  upcoming: 'border-border bg-card',
};

/** Reads whether a step is behind, at or ahead of the current one. */
function getStepState(stepNumber: OnboardingStep, currentStep: OnboardingStep): StepState {
  if (stepNumber === currentStep) return 'current';
  return stepNumber < currentStep ? 'completed' : 'upcoming';
}

/** Draws one step: a numbered circle (a check once done) and its label, which wraps on narrow screens. */
function ProgressStep({ stepNumber, state }: { stepNumber: OnboardingStep; state: StepState }) {
  const label = ONBOARDING_STEP_LABELS[stepNumber - 1];
  return (
    <Box className="shrink-0 flex-row items-center gap-2" testID={`onboarding-step-${stepNumber}`}>
      <Box
        className={`size-7 items-center justify-center rounded-full border ${MARKER_CLASSES[state]}`}
      >
        {state === 'completed' ? (
          <Icon color="primary" icon="check" size={16} />
        ) : (
          <Text
            className={state === 'current' ? 'text-primary-foreground' : 'text-muted-foreground'}
            variant="label"
          >
            {stepNumber}
          </Text>
        )}
      </Box>
      <Text
        className={`${stepNumber === 1 ? 'w-26' : 'w-22'} lg:w-auto ${state === 'current' ? 'text-foreground' : 'text-muted-foreground'}`}
        variant="label"
      >
        {label}
      </Text>
    </Box>
  );
}

/** Shows where the seller is in the two-step setup: two circles joined by a line that turns primary once the first step is done. */
export function OnboardingProgress({ step }: { step: OnboardingStep }) {
  return (
    <Box
      accessible
      accessibilityLabel="Onboarding progress"
      accessibilityRole="progressbar"
      accessibilityValue={{
        min: 1,
        max: 2,
        now: step,
        text: `Step ${step} of 2: ${ONBOARDING_STEP_LABELS[step - 1]}`,
      }}
      className="mx-auto w-full flex-row items-center gap-2 lg:max-w-[662px]"
    >
      <ProgressStep stepNumber={1} state={getStepState(1, step)} />
      <Box
        className={`h-px min-w-px flex-1 ${step === 2 ? 'bg-primary' : 'bg-border'}`}
        testID="onboarding-progress-connector"
      />
      <ProgressStep stepNumber={2} state={getStepState(2, step)} />
    </Box>
  );
}
