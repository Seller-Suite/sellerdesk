import {
  ChannelNotFoundError,
  ConnectAttemptInvalidError,
  ConnectForbiddenError,
  ConnectStaleError,
  ConnectUnresolvedError,
  GatewayError,
} from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/errors';

describe('connect errors', () => {
  it.each([
    [new ConnectAttemptInvalidError(), 'connect_attempt_invalid'],
    [new ConnectStaleError(), 'connect_attempt_stale'],
    [new ConnectForbiddenError(), 'forbidden'],
    [new ConnectUnresolvedError(), 'connect_attempt_unresolved'],
    [new ChannelNotFoundError(), 'channel_not_found'],
  ])('carries only a fixed code that names no tenant data: %s', (error, code) => {
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(code);
  });

  it('keeps the provider failure kind', () => {
    expect(new GatewayError('timeout').kind).toBe('timeout');
    expect(new GatewayError('rejected').kind).toBe('rejected');
  });
});
