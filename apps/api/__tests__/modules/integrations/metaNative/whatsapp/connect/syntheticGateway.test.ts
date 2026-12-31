import { GatewayError } from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/errors';
import { createSyntheticWhatsAppGateway } from '../../../../../../src/modules/integrations/metaNative/whatsapp/connect/syntheticGateway';

describe('synthetic WhatsApp gateway', () => {
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('issues a different random token per exchange and records each step', async () => {
    const { gateway, calls } = createSyntheticWhatsAppGateway();
    const first = await gateway.exchangeCode({ attemptId: 'a', code: 'synthetic-ok' });
    const second = await gateway.exchangeCode({ attemptId: 'b', code: 'synthetic-ok' });
    expect(first.accessToken).not.toBe(second.accessToken);
    expect(calls.map((call) => call.step)).toEqual(['exchangeCode', 'exchangeCode']);
  });

  it.each(['', 'ok', 'real-looking-code', 'synthetic-unknown'])(
    'rejects the code %j instead of guessing a scenario',
    async (code) => {
      const { gateway } = createSyntheticWhatsAppGateway();
      await expect(gateway.exchangeCode({ attemptId: 'a', code })).rejects.toMatchObject({
        kind: 'rejected',
      });
    }
  );

  it('reports a timeout for the exchange_timeout scenario', async () => {
    const { gateway } = createSyntheticWhatsAppGateway();
    await expect(
      gateway.exchangeCode({ attemptId: 'a', code: 'synthetic-exchange_timeout' })
    ).rejects.toBeInstanceOf(GatewayError);
  });

  it('refuses every later call that does not carry a token it issued', async () => {
    const { gateway } = createSyntheticWhatsAppGateway();
    const forged = 'synthetic-token-forged';
    await expect(
      gateway.discoverNumber({ accessToken: forged, wabaId: '1', phoneNumberId: '2' })
    ).rejects.toMatchObject({ kind: 'rejected' });
    await expect(
      gateway.subscribeApp({ accessToken: forged, wabaId: '1', isCoexistence: true })
    ).rejects.toMatchObject({ kind: 'rejected' });
    await expect(
      gateway.readSubscriptions({ accessToken: forged, wabaId: '1' })
    ).rejects.toMatchObject({ kind: 'rejected' });
    await expect(
      gateway.readHealth({ accessToken: forged, phoneNumberId: '2' })
    ).rejects.toMatchObject({ kind: 'rejected' });
  });

  it('plays each scenario through discovery, subscription and health', async () => {
    const { gateway } = createSyntheticWhatsAppGateway();
    const issue = async (scenario: string) =>
      (await gateway.exchangeCode({ attemptId: 'a', code: `synthetic-${scenario}` })).accessToken;
    const missing = await issue('number_missing');
    expect(
      await gateway.discoverNumber({ accessToken: missing, wabaId: '1', phoneNumberId: '2' })
    ).toBeNull();
    const standard = await issue('ok_standard');
    expect(
      await gateway.discoverNumber({ accessToken: standard, wabaId: '1', phoneNumberId: '2' })
    ).toMatchObject({ isCoexistence: false, phoneNumberId: '2', wabaId: '1' });
    expect(await gateway.readSubscriptions({ accessToken: standard, wabaId: '1' })).toEqual([
      'messages',
    ]);
    const coexistence = await issue('ok');
    expect(await gateway.readSubscriptions({ accessToken: coexistence, wabaId: '1' })).toEqual([
      'messages',
      'smb_message_echoes',
    ]);
    expect(await gateway.readHealth({ accessToken: coexistence, phoneNumberId: '2' })).toEqual({
      status: 'CONNECTED',
      qualityRating: 'GREEN',
    });
    const none = await issue('subscription_missing');
    expect(await gateway.readSubscriptions({ accessToken: none, wabaId: '1' })).toEqual([]);
    expect(
      await gateway.readHealth({ accessToken: await issue('status_risk'), phoneNumberId: '2' })
    ).toMatchObject({ status: 'RESTRICTED' });
    expect(
      await gateway.readHealth({ accessToken: await issue('quality_risk'), phoneNumberId: '2' })
    ).toMatchObject({ qualityRating: 'RED' });
    await expect(
      gateway.readHealth({ accessToken: await issue('health_timeout'), phoneNumberId: '2' })
    ).rejects.toMatchObject({ kind: 'timeout' });
    await gateway.subscribeApp({ accessToken: coexistence, wabaId: '1', isCoexistence: true });
  });

  it('can refuse or time out the subscription and refuse the health read, to exercise unknown outcomes', async () => {
    const { gateway } = createSyntheticWhatsAppGateway();
    const issue = async (scenario: string) =>
      (await gateway.exchangeCode({ attemptId: 'a', code: `synthetic-${scenario}` })).accessToken;
    await expect(
      gateway.subscribeApp({
        accessToken: await issue('subscribe_rejected'),
        wabaId: '1',
        isCoexistence: true,
      })
    ).rejects.toMatchObject({ kind: 'rejected' });
    await expect(
      gateway.subscribeApp({
        accessToken: await issue('subscribe_timeout'),
        wabaId: '1',
        isCoexistence: true,
      })
    ).rejects.toMatchObject({ kind: 'timeout' });
    await expect(
      gateway.readHealth({ accessToken: await issue('health_rejected'), phoneNumberId: '2' })
    ).rejects.toMatchObject({ kind: 'rejected' });
  });
});
