import {
  type BillingCurrency,
  DEFAULT_PLAN_CODE,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  type PlanDefinition,
} from '@repo/contracts';
import { Box, Button, useIsWideLayout } from '@repo/ui';
import { useRef, useState } from 'react';
import type { View } from 'react-native';

import { NoticeDialog } from '../noticeDialog';

import { PLAN_COMING_SOON_COPY, PLAN_GROUP_LABEL } from './constants';
import { PlanAccordionItem } from './planAccordionItem';
import { PlanCard } from './planCard';
import { PlanFeatureGuide } from './planFeatureGuide';

type PlanPickerProps = {
  billingCurrency: BillingCurrency;
};

/**
 * Lists every catalogue plan priced in the billing currency: side by side with a feature guide on wide screens and as a
 * single-open accordion on narrow ones. Only the default plan can be chosen; pressing any other opens a coming-soon dialog.
 */
export function PlanPicker({ billingCurrency }: PlanPickerProps) {
  const isWide = useIsWideLayout();
  const [unavailablePlan, setUnavailablePlan] = useState<PlanDefinition>();
  // The plan control that opened the dialog, so focus returns to it when the dialog closes.
  const dialogTriggerRef = useRef<View | null>(null);
  const [expandedCode, setExpandedCode] = useState<string | undefined>(DEFAULT_PLAN_CODE);

  /** Keeps the default plan selected and explains that any other plan is not available yet. */
  function choosePlan(plan: PlanDefinition, trigger: View | null) {
    if (plan.code === DEFAULT_PLAN_CODE) return;
    dialogTriggerRef.current = trigger;
    setUnavailablePlan(plan);
  }

  /** On narrow screens, pressing the default plan opens or closes its details; any other plan opens the dialog. */
  function pressAccordionPlan(plan: PlanDefinition, trigger: View | null) {
    if (plan.code !== DEFAULT_PLAN_CODE) {
      choosePlan(plan, trigger);
      return;
    }
    setExpandedCode((current) => (current === plan.code ? undefined : plan.code));
  }

  return (
    <Box testID="plan-picker">
      {isWide ? (
        <Box
          accessibilityLabel={PLAN_GROUP_LABEL}
          accessibilityRole="radiogroup"
          className="flex-row items-start gap-4"
        >
          <PlanFeatureGuide />
          {PLAN_CODES_IN_ORDER.map((code) => (
            <PlanCard
              billingCurrency={billingCurrency}
              isSelected={code === DEFAULT_PLAN_CODE}
              key={code}
              onSelect={choosePlan}
              plan={PLAN_CATALOGUE[code]}
            />
          ))}
        </Box>
      ) : (
        <Box accessibilityLabel={PLAN_GROUP_LABEL} accessibilityRole="radiogroup" className="gap-2">
          {PLAN_CODES_IN_ORDER.map((code) => (
            <PlanAccordionItem
              billingCurrency={billingCurrency}
              isExpanded={expandedCode === code}
              isSelected={code === DEFAULT_PLAN_CODE}
              key={code}
              onPress={pressAccordionPlan}
              plan={PLAN_CATALOGUE[code]}
            />
          ))}
        </Box>
      )}
      <NoticeDialog
        finalFocusRef={dialogTriggerRef}
        message={unavailablePlan ? PLAN_COMING_SOON_COPY.message(unavailablePlan.name) : undefined}
        onClose={() => setUnavailablePlan(undefined)}
        testID="plan-coming-soon-dialog"
        title={PLAN_COMING_SOON_COPY.title}
        visible={unavailablePlan !== undefined}
      >
        <Button
          label={PLAN_COMING_SOON_COPY.action}
          onPress={() => setUnavailablePlan(undefined)}
        />
      </NoticeDialog>
    </Box>
  );
}
