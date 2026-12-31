import { API_ERROR_CODES, AUTH_VALIDATION_ERROR_CODE } from '../src';

describe('API_ERROR_CODES', () => {
  it('lists the codes of docs/unified-inbox/01 §5.3, lowercase snake_case', () => {
    expect(Object.values(API_ERROR_CODES).sort()).toEqual(
      [
        'unauthorized',
        'forbidden',
        'plan_limit_reached',
        'feature_not_in_plan',
        'invitation_invalid',
        'workspace_not_found',
        'conversation_not_found',
        'channel_not_found',
        'attachment_not_found',
        'message_not_found',
        'not_found',
        'malformed_request',
        'validation_failed',
        'client_upgrade_required',
        'payload_too_large',
        'idempotency_conflict',
        'sku_conflict',
        'stock_conflict',
        'order_version_conflict',
        'assignment_conflict',
        'assignee_unavailable',
        'settings_version_conflict',
        'retry_not_allowed',
        'connect_attempt_invalid',
        'window_expired',
        'template_not_approved',
        'template_params_invalid',
        'channel_disconnected',
        'attachment_too_large',
        'attachment_type_unsupported',
        'rate_limited',
        'provider_unavailable',
        'provider_rejected',
        'unknown_outcome',
        'service_unavailable',
        'internal_error',
      ].sort()
    );
    for (const code of Object.values(API_ERROR_CODES)) {
      expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/);
    }
  });

  it('keeps the SKU conflict code distinct from validation and idempotency conflicts', () => {
    expect(API_ERROR_CODES.SKU_CONFLICT).toBe('sku_conflict');
    expect(API_ERROR_CODES.SKU_CONFLICT).not.toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(API_ERROR_CODES.SKU_CONFLICT).not.toBe(API_ERROR_CODES.IDEMPOTENCY_CONFLICT);
    expect(API_ERROR_CODES.ORDER_VERSION_CONFLICT).toBe('order_version_conflict');
    expect(API_ERROR_CODES.ORDER_VERSION_CONFLICT).not.toBe(API_ERROR_CODES.IDEMPOTENCY_CONFLICT);
  });

  it('shares the validation code with the auth routes', () => {
    expect(AUTH_VALIDATION_ERROR_CODE).toBe(API_ERROR_CODES.VALIDATION_FAILED);
  });
});
