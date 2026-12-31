import {
  AI_COPILOT_DRAFT_MAX_LINES,
  AI_COPILOT_DRAFT_MAX_QUANTITY,
  AI_COPILOT_HANDOFF_CAUSES,
  AI_COPILOT_HANDOFF_REASONS,
  AI_COPILOT_TEXT_MAX_LENGTH,
  AI_COPILOT_REQUIRED_PERMISSIONS,
  ROLE_PERMISSIONS,
} from '@repo/contracts';

import {
  AGENT_HANDOFF_SUMMARIES,
  MAX_DRAFT_LINES,
  MAX_DRAFT_QUANTITY,
  MAX_TEXT_LENGTH,
} from '../../../src/modules/aiAgent/constants';
import { agentActionSchema } from '../../../src/modules/aiAgent/contracts';

describe('public AI copilot contract stays aligned with the provider-facing foundation', () => {
  it('uses the same bounds', () => {
    expect(AI_COPILOT_TEXT_MAX_LENGTH).toBe(MAX_TEXT_LENGTH);
    expect(AI_COPILOT_DRAFT_MAX_LINES).toBe(MAX_DRAFT_LINES);
    expect(AI_COPILOT_DRAFT_MAX_QUANTITY).toBe(MAX_DRAFT_QUANTITY);
  });

  it('names every system handoff cause the service can produce, plus the model-requested one', () => {
    expect([...AI_COPILOT_HANDOFF_CAUSES].sort()).toEqual(
      ['provider', ...Object.keys(AGENT_HANDOFF_SUMMARIES)].sort()
    );
  });

  it('names every handoff reason a provider may request', () => {
    const handoff = agentActionSchema.options.find(
      (option) => option.shape.kind.value === 'handoff'
    );
    expect([...AI_COPILOT_HANDOFF_REASONS].sort()).toEqual(
      [...(handoff!.shape as { reason: { options: string[] } }).reason.options].sort()
    );
  });

  it('is available to every workspace role, so denial comes from the route, not from an empty matrix', () => {
    for (const permissions of Object.values(ROLE_PERMISSIONS)) {
      for (const required of AI_COPILOT_REQUIRED_PERMISSIONS) {
        expect(permissions).toContain(required);
      }
    }
  });
});
