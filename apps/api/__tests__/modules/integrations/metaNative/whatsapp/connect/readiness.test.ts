import { evaluateReadiness } from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/readiness';

const HEALTHY = { status: 'CONNECTED', qualityRating: 'GREEN' };

describe('evaluateReadiness', () => {
  it('is ready with the messages subscription and a healthy number', () => {
    expect(
      evaluateReadiness({ isCoexistence: false, subscribedFields: ['messages'], health: HEALTHY })
    ).toEqual({ ready: true });
  });

  it('requires the echo subscription for a Coexistence number', () => {
    expect(
      evaluateReadiness({ isCoexistence: true, subscribedFields: ['messages'], health: HEALTHY })
    ).toEqual({ ready: false, reason: 'subscription_missing' });
    expect(
      evaluateReadiness({
        isCoexistence: true,
        subscribedFields: ['messages', 'smb_message_echoes'],
        health: HEALTHY,
      })
    ).toEqual({ ready: true });
  });

  it('is not ready when nothing is read back', () => {
    expect(
      evaluateReadiness({ isCoexistence: false, subscribedFields: [], health: HEALTHY })
    ).toEqual({ ready: false, reason: 'subscription_missing' });
  });

  it.each(['BANNED', 'restricted', 'RATE_LIMITED', 'FLAGGED', 'DISCONNECTED', 'DELETED'])(
    'is not ready for provider status %s',
    (status) => {
      expect(
        evaluateReadiness({
          isCoexistence: false,
          subscribedFields: ['messages'],
          health: { status, qualityRating: 'GREEN' },
        })
      ).toEqual({ ready: false, reason: 'status_risk' });
    }
  );

  it('is not ready when the health status is missing', () => {
    expect(
      evaluateReadiness({
        isCoexistence: false,
        subscribedFields: ['messages'],
        health: { status: '', qualityRating: 'GREEN' },
      })
    ).toEqual({ ready: false, reason: 'status_risk' });
  });

  it.each(['YELLOW', 'red'])('is not ready for quality rating %s', (qualityRating) => {
    expect(
      evaluateReadiness({
        isCoexistence: false,
        subscribedFields: ['messages'],
        health: { status: 'CONNECTED', qualityRating },
      })
    ).toEqual({ ready: false, reason: 'quality_risk' });
  });

  it('accepts a number whose quality is not yet rated', () => {
    expect(
      evaluateReadiness({
        isCoexistence: false,
        subscribedFields: ['messages'],
        health: { status: 'CONNECTED', qualityRating: null },
      })
    ).toEqual({ ready: true });
  });
});
