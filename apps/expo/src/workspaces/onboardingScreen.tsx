import {
  CreateWorkspaceScreen,
  EntranceReveal,
  Wordmark,
  type WorkspaceSetupInput,
} from '@repo/auth';
import { DEFAULT_PLAN_CODE, getBillingCurrency, PLAN_CATALOGUE } from '@repo/contracts';
import { Banner, Box, Button, Screen, Text } from '@repo/ui';
import { useEffect, useRef, useState } from 'react';
import { BackHandler, type View, Platform } from 'react-native';

import type { SignOutPhase } from '@/auth/signOutLifecycle';

import { CHOOSE_PLAN_HEADING } from './constants';
import { useWorkspaceSetup } from './hooks/useWorkspaceSetup';
import { OnboardingHeaderActions } from './onboardingHeaderActions';
import { OnboardingProgress } from './onboardingProgress';
import { PlanPicker } from './planPicker/planPicker';
import type { OnboardingAccount } from './types';
import { focusStepHeading, getDeviceCountry } from './utils';

// Where the single create action stands: idle until pressed, creating while the request runs, and created once the
// server returns the workspace. Only idle accepts a press, so a created workspace can never be created again here.
type CreatePhase = 'idle' | 'creating' | 'created';

/** Keeps the business form while the plan step is open, and creates the workspace on the default plan only after review. Plan prices follow the country and currency on the current draft. */
export function OnboardingScreen({
  userId,
  account,
  onSignOut,
  signOutPhase,
  onWorkspaceCreated,
}: {
  userId?: string;
  /** Who is signed in, as proven by the route; undefined until confirmed, which holds the header's sign-out back. */
  account: OnboardingAccount | undefined;
  /** Signs the seller out from the header account button; resolves true on success. */
  onSignOut: () => Promise<boolean>;
  signOutPhase?: SignOutPhase;
  /** Called with the new workspace id once the server has created it, so the route can select it and leave setup. */
  onWorkspaceCreated?: (workspaceId: string) => boolean | void;
}) {
  const [initialCountry] = useState(getDeviceCountry);
  const [draft, setDraft] = useState<WorkspaceSetupInput>();
  const [phase, setPhase] = useState<CreatePhase>('idle');
  const [error, setError] = useState<string>();
  // A ref blocks a second press in the same tick, before the phase update has rendered.
  const submissionPending = useRef(false);
  // Points at the wrapper around the plan step heading, which takes programmatic focus on web.
  const headingRef = useRef<View>(null);
  const { createWorkspace } = useWorkspaceSetup(userId, onWorkspaceCreated);
  const isLocked = phase !== 'idle';
  const defaultPlan = PLAN_CATALOGUE[DEFAULT_PLAN_CODE];

  // Treats Android Back as a step change on the plan step; once the workspace exists, Back does nothing.
  useEffect(() => {
    if (!draft || Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!isLocked) setDraft(undefined);
      return true;
    });
    return () => subscription.remove();
  }, [draft, isLocked]);

  // Moves focus to the plan step heading whenever that step opens.
  useEffect(() => {
    if (draft) focusStepHeading(headingRef.current, CHOOSE_PLAN_HEADING);
  }, [draft]);

  /** Advances with validated business details and leaves the form mounted for Back. */
  async function reviewPlan(input: WorkspaceSetupInput) {
    setDraft(input);
    return { ok: true } as const;
  }

  /** Creates the workspace on the default plan. A failure keeps the draft and shows the server message; a success locks the step. */
  async function createOnDefaultPlan() {
    if (!draft || isLocked || submissionPending.current) return;
    submissionPending.current = true;
    setPhase('creating');
    setError(undefined);
    let created = false;
    try {
      const result = await createWorkspace(draft);
      created = result.ok;
      if (result.ok) setPhase('created');
      else setError(result.error.message);
    } finally {
      submissionPending.current = false;
      if (!created) setPhase('idle');
    }
  }

  return (
    <Box className="flex-1 bg-background">
      <Box className={draft ? 'hidden' : 'flex-1'}>
        <CreateWorkspaceScreen
          initialCountry={initialCountry}
          onCreateWorkspace={reviewPlan}
          submitLabel="Continue"
          progress={<OnboardingProgress step={1} />}
          headerActions={
            <OnboardingHeaderActions
              account={account}
              onSignOut={onSignOut}
              signOutPhase={signOutPhase}
            />
          }
        />
      </Box>
      {draft ? (
        <Box className="flex-1">
          <Screen contentContainerClassName="mx-auto w-full max-w-7xl p-4 lg:p-8 web:lg:p-6">
            <EntranceReveal>
              <Box className="gap-4 lg:gap-6">
                <Box className="flex-row items-center justify-between">
                  <Wordmark />
                  <OnboardingHeaderActions
                    account={account}
                    onSignOut={onSignOut}
                    signOutPhase={signOutPhase}
                  />
                </Box>
                <OnboardingProgress step={2} />
                <Box ref={headingRef} tabIndex={-1}>
                  <Text accessibilityRole="header" className="lg:text-center" variant="display">
                    {CHOOSE_PLAN_HEADING}
                  </Text>
                </Box>
                <PlanPicker billingCurrency={getBillingCurrency(draft)} />
                {error ? <Banner tone="error">{error}</Banner> : null}
                <Box className="flex-col-reverse gap-2 lg:flex-row lg:justify-end lg:gap-4">
                  <Button
                    className="lg:w-60"
                    variant="ghost"
                    label="Back to business setup"
                    disabled={isLocked}
                    onPress={() => setDraft(undefined)}
                  />
                  <Button
                    className="lg:w-75"
                    label={`Create workspace on ${defaultPlan.name}`}
                    loading={phase === 'creating'}
                    disabled={isLocked}
                    onPress={() => void createOnDefaultPlan()}
                  />
                </Box>
              </Box>
            </EntranceReveal>
          </Screen>
        </Box>
      ) : null}
    </Box>
  );
}
