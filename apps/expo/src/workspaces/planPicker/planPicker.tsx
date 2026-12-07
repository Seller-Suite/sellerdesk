import { PLAN_CATALOGUE, PLAN_CODES_IN_ORDER } from '@repo/contracts';
import { Box } from '@repo/ui';

import { PlanCard } from './planCard';

/** Lists every catalogue plan in display order as read-only cards: there is no selection and no plan can be bought yet. */
export function PlanPicker() {
  return (
    <Box className="gap-3 lg:flex-row lg:gap-4" testID="plan-picker">
      {PLAN_CODES_IN_ORDER.map((code) => (
        <PlanCard key={code} plan={PLAN_CATALOGUE[code]} />
      ))}
    </Box>
  );
}
