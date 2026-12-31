import { ApiError, AiProposalScopeError } from '@repo/api-client';

import { AI_COPILOT_ERROR_MESSAGES } from '@/aiCopilot/constants';
import {
  AiCopilotRetiredError,
  buildDraftSummaryText,
  canUseAiCopilot,
  describeDraftLine,
  describeProposalFailure,
  sumDraftLines,
} from '@/aiCopilot/utils';

const line = {
  variantId: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e',
  quantity: 3,
  productName: 'TEST-ONLY Kurta',
  variantLabel: null,
  unitPriceMinor: 1050,
  currency: 'INR',
  availableQuantity: 9,
};

describe('canUseAiCopilot', () => {
  it('needs all three permissions', () => {
    expect(canUseAiCopilot(['inbox.read', 'inbox.reply', 'products.read'])).toBe(true);
    expect(canUseAiCopilot(['inbox.read', 'inbox.reply'])).toBe(false);
    expect(canUseAiCopilot([])).toBe(false);
  });
});

describe('describeProposalFailure', () => {
  it('maps a retired request to its fixed, retryable message', () => {
    expect(describeProposalFailure(new AiCopilotRetiredError())).toEqual({
      message: AI_COPILOT_ERROR_MESSAGES.RETIRED,
      retryable: true,
    });
  });

  it('treats a scope error and 429 as retryable, and other refusals as final', () => {
    expect(describeProposalFailure(new AiProposalScopeError())).toEqual({
      message: AI_COPILOT_ERROR_MESSAGES.SCOPE,
      retryable: true,
    });
    expect(describeProposalFailure(new ApiError(429, 'rate_limited', 'x')).retryable).toBe(true);
    expect(describeProposalFailure(new ApiError(401, 'unauthorized', 'x')).retryable).toBe(false);
    expect(describeProposalFailure(new ApiError(500, 'internal_error', 'x'))).toEqual({
      message: AI_COPILOT_ERROR_MESSAGES.GENERIC,
      retryable: true,
    });
    expect(describeProposalFailure('anything')).toEqual({
      message: AI_COPILOT_ERROR_MESSAGES.GENERIC,
      retryable: true,
    });
  });
});

describe('draft line helpers', () => {
  it('sums one currency and refuses to total mixed currencies or no lines', () => {
    expect(sumDraftLines([line, { ...line, quantity: 1 }])).toEqual({
      currency: 'INR',
      totalMinor: 4200,
    });
    expect(sumDraftLines([line, { ...line, currency: 'USD' }])).toBeNull();
    expect(sumDraftLines([])).toBeNull();
  });

  it('names a line with its variant only when it has one', () => {
    expect(describeDraftLine(line)).toBe('TEST-ONLY Kurta');
    expect(describeDraftLine({ ...line, variantLabel: 'M' })).toBe('TEST-ONLY Kurta (M)');
  });

  it('leaves the total out of the summary for mixed currencies', () => {
    expect(buildDraftSummaryText([line, { ...line, currency: 'USD' }])).not.toContain('Total');
    expect(buildDraftSummaryText([line])).toContain('Draft order (not created):');
  });
});
