import { randomBytes } from 'node:crypto';

import { COEXISTENCE_SUBSCRIPTION_FIELD, REQUIRED_SUBSCRIPTION_FIELDS } from './constants';
import { GatewayError } from './errors';
import type { DiscoveredNumber, WhatsAppConnectGateway } from './types';

/** Outcomes the synthetic gateway can play; the signup code selects one, so a test chooses it without a provider. */
export const SYNTHETIC_SCENARIOS = [
  'ok',
  'ok_standard',
  'exchange_timeout',
  'exchange_rejected',
  'number_missing',
  'subscription_missing',
  'quality_risk',
  'status_risk',
  'health_timeout',
  'subscribe_rejected',
  'subscribe_timeout',
  'health_rejected',
] as const;
export type SyntheticScenario = (typeof SYNTHETIC_SCENARIOS)[number];

export const SYNTHETIC_CODE_PREFIX = 'synthetic-';

export type SyntheticCall = {
  step: 'exchangeCode' | 'discoverNumber' | 'subscribeApp' | 'readSubscriptions' | 'readHealth';
  scenario: SyntheticScenario;
};

/** Picks the scenario from a code such as `synthetic-quality_risk`; anything else is a rejected code. */
function scenarioForCode(code: string): SyntheticScenario | null {
  if (!code.startsWith(SYNTHETIC_CODE_PREFIX)) return null;
  const name = code.slice(SYNTHETIC_CODE_PREFIX.length);
  return SYNTHETIC_SCENARIOS.find((scenario) => scenario === name) ?? null;
}

/**
 * In-memory stand-in for Meta. It performs no network traffic and holds no credentials; the token it hands out is
 * random per exchange. It must be injected explicitly and is never a default, so production cannot pick it up by accident.
 */
export function createSyntheticWhatsAppGateway() {
  const calls: SyntheticCall[] = [];
  const tokenScenarios = new Map<string, SyntheticScenario>();

  /** Looks up the scenario a token was issued under; an unknown token is a rejected call. */
  function scenarioFor(accessToken: string) {
    const scenario = tokenScenarios.get(accessToken);
    if (!scenario) throw new GatewayError('rejected');
    return scenario;
  }

  const gateway: WhatsAppConnectGateway = {
    async exchangeCode({ code }) {
      const scenario = scenarioForCode(code);
      calls.push({ step: 'exchangeCode', scenario: scenario ?? 'exchange_rejected' });
      if (!scenario || scenario === 'exchange_rejected') throw new GatewayError('rejected');
      if (scenario === 'exchange_timeout') throw new GatewayError('timeout');
      const accessToken = `synthetic-token-${randomBytes(12).toString('hex')}`;
      tokenScenarios.set(accessToken, scenario);
      return { accessToken, tokenExpiresAt: null };
    },
    async discoverNumber({ accessToken, wabaId, phoneNumberId }) {
      const scenario = scenarioFor(accessToken);
      calls.push({ step: 'discoverNumber', scenario });
      if (scenario === 'number_missing') return null;
      const number: DiscoveredNumber = {
        wabaId,
        phoneNumberId,
        verifiedName: 'Synthetic Store',
        displayPhoneNumber: '+91 99999 00000',
        isCoexistence: scenario !== 'ok_standard',
      };
      return number;
    },
    async subscribeApp({ accessToken }) {
      const scenario = scenarioFor(accessToken);
      calls.push({ step: 'subscribeApp', scenario });
      if (scenario === 'subscribe_rejected') throw new GatewayError('rejected');
      if (scenario === 'subscribe_timeout') throw new GatewayError('timeout');
    },
    async readSubscriptions({ accessToken }) {
      const scenario = scenarioFor(accessToken);
      calls.push({ step: 'readSubscriptions', scenario });
      if (scenario === 'subscription_missing') return [];
      return scenario === 'ok_standard'
        ? [...REQUIRED_SUBSCRIPTION_FIELDS]
        : [...REQUIRED_SUBSCRIPTION_FIELDS, COEXISTENCE_SUBSCRIPTION_FIELD];
    },
    async readHealth({ accessToken }) {
      const scenario = scenarioFor(accessToken);
      calls.push({ step: 'readHealth', scenario });
      if (scenario === 'health_timeout') throw new GatewayError('timeout');
      if (scenario === 'health_rejected') throw new GatewayError('rejected');
      if (scenario === 'status_risk') return { status: 'RESTRICTED', qualityRating: 'GREEN' };
      if (scenario === 'quality_risk') return { status: 'CONNECTED', qualityRating: 'RED' };
      return { status: 'CONNECTED', qualityRating: 'GREEN' };
    },
  };

  return { gateway, calls };
}
