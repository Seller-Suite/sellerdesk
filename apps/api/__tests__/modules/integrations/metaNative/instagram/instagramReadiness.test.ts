import { INSTAGRAM_CAPABILITIES } from '../../../../../src/modules/integrations/metaNative/instagram/constants';
import { getInstagramAdapterStatus } from '../../../../../src/modules/integrations/metaNative/instagram/instagramReadiness';
import { metaNative } from '../../../../../src/modules/integrations/metaNative/metaWebhookVerifier';
import {
  IG_CHANNEL,
  IG_SECRET,
  IG_TOKEN,
  FIXTURE_COVERAGE,
  channelRoute,
  envelope,
  incoming,
  signedBytes,
} from '../../../../utils/instagramFixtures';
import { verifyAndMapInstagramReceipts } from '../../../../../src/modules/integrations/metaNative/instagram/instagramReceiptMapper';

describe('Instagram adapter status', () => {
  it('is versioned, synthetic and never live by default', () => {
    const status = getInstagramAdapterStatus();
    expect(status).toMatchObject({
      version: 1,
      adapter: 'instagram',
      mode: 'synthetic',
      liveEnabled: false,
    });
    expect(status.blockers.pendingApprovals).toEqual([
      'SP-03',
      'PP-3',
      'Q-META-1',
      'Q-META-3',
      'LIVE_INTAKE_REVIEW',
    ]);
    expect(status.blockers.stagedIntegrations.length).toBeGreaterThan(0);
  });

  it('cannot enable live use even when every approval is recorded', () => {
    const status = getInstagramAdapterStatus({
      'SP-03': 'approved',
      'PP-3': 'approved',
      'Q-META-1': 'approved',
      'Q-META-3': 'approved',
      LIVE_INTAKE_REVIEW: 'approved',
    });
    expect(status.blockers.pendingApprovals).toEqual([]);
    expect(status.liveEnabled).toBe(false);
    expect(status.blockers.stagedIntegrations.length).toBeGreaterThan(0);
  });

  it('keeps unverified provider behaviour disabled or not implemented', () => {
    expect(INSTAGRAM_CAPABILITIES).toMatchObject({
      receive_read: 'disabled',
      receive_unsend: 'disabled',
      receive_media: 'disabled',
      reply_media: 'disabled',
      token_refresh: 'not_implemented',
      profile_fetch: 'not_implemented',
    });
  });

  it('has a named synthetic fixture for every synthetic-verified capability and none for the rest', () => {
    for (const [capability, state] of Object.entries(INSTAGRAM_CAPABILITIES)) {
      const covered = FIXTURE_COVERAGE[capability as keyof typeof INSTAGRAM_CAPABILITIES] ?? [];
      if (state === 'synthetic_verified') expect(covered.length).toBeGreaterThan(0);
      else expect(covered).toEqual([]);
    }
  });

  it('serializes without credentials', () => {
    const json = JSON.stringify(getInstagramAdapterStatus());
    expect(json).not.toContain(IG_SECRET);
    expect(json).not.toContain(IG_TOKEN);
    expect(json).not.toMatch(/"(token|secret|password|authorization)"/i);
  });
});

describe('closed shared gate (staged integration guard)', () => {
  // Fails when the shared ingestion path starts accepting Instagram, as a prompt to update the
  // staged integration list and re-review the approvals before any live use.
  it('still reports the shared verifier as not ready for Instagram even for a valid signature', () => {
    const provider = metaNative({
      META_APP_SECRET: IG_SECRET,
      META_WEBHOOK_VERIFY_TOKEN: 'fixture',
    });
    const { raw, signature } = signedBytes(envelope([incoming({ mid: 'm_1', text: 'Hi' })]));
    expect(provider.verifyAndParseWebhook('instagram', raw, signature)).toBe('not_ready');
    // The adapter-specific path is ready only as a pure plan; nothing was persisted or sent.
    expect(
      verifyAndMapInstagramReceipts({
        raw,
        signature,
        secret: IG_SECRET,
        channels: [channelRoute()],
      })
    ).toMatchObject({ ok: true, plan: { rows: [{ channelId: IG_CHANNEL }] } });
  });
});
