import {
  COEXISTENCE_SUBSCRIPTION_FIELD,
  NOT_READY_REASONS,
  REQUIRED_SUBSCRIPTION_FIELDS,
  RISK_PROVIDER_STATUSES,
  RISK_QUALITY_RATINGS,
} from './constants';
import type { NumberHealth, ReadinessVerdict } from './types';

/** Decides from read-back facts alone whether a number may be marked connected; any missing fact means not ready. */
export function evaluateReadiness({
  isCoexistence,
  subscribedFields,
  health,
}: {
  isCoexistence: boolean;
  subscribedFields: readonly string[];
  health: NumberHealth;
}): ReadinessVerdict {
  const required: readonly string[] = isCoexistence
    ? [...REQUIRED_SUBSCRIPTION_FIELDS, COEXISTENCE_SUBSCRIPTION_FIELD]
    : REQUIRED_SUBSCRIPTION_FIELDS;
  if (!required.every((field) => subscribedFields.includes(field))) {
    return { ready: false, reason: NOT_READY_REASONS.subscriptionMissing };
  }
  // A health read that returns no status proves nothing, so it cannot count as healthy.
  if (!health.status || RISK_PROVIDER_STATUSES.includes(health.status.toUpperCase())) {
    return { ready: false, reason: NOT_READY_REASONS.statusRisk };
  }
  if (health.qualityRating && RISK_QUALITY_RATINGS.includes(health.qualityRating.toUpperCase())) {
    return { ready: false, reason: NOT_READY_REASONS.qualityRisk };
  }
  return { ready: true };
}
