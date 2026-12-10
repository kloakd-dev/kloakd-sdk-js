/**
 * whoami(), usage() and Kloakd.fromApiKey (Unreleased): a key holder learns
 * the organisation id the client needs, and the data used (SDK end-to-end
 * test, 10 Dec 2026). Also the stream event's `type` alias.
 */
import { AuthenticationError, Kloakd } from '../src/index.js';
import { parsePipelineEvent } from '../src/_events.js';
import { makeClient, mockFetch, ORG_PREFIX, TEST_API_KEY, TEST_BASE_URL, TEST_ORG_ID } from './helpers.js';

type Call = [string, RequestInit];
const calls = (f: { mock: { calls: unknown[][] } }) => f.mock.calls as unknown as Call[];

const ME = {
  organization_id: TEST_ORG_ID,
  organization_slug: 'acme-org',
  organization_name: 'Acme',
  plan_tier: 'pro',
  entitled_modules: ['evadr', 'webgrph'],
  credential: 'api_key',
};
const USED = {
  tier: 'pro', allowed: true, reason: null,
  period_start: '2026-12-04T22:34:20+00:00', period_end: '2027-01-04T22:34:20+00:00',
  gb_used: 0.000768, gb_limit: 10.0, gb_remaining: 9.999232, gb_pct: 0.0,
  topup_gb_remaining: 0.0, logged_bytes: 768105, attributed_bytes: 756085,
  by_kind_bytes: { crawl: 727459, fetch: 12551 }, by_proxy_type_bytes: {}, by_day: [],
  periods: [{ period_start: '2026-12-04T22:34:20+00:00', period_end: '2027-01-04T22:34:20+00:00', gb_used: 0.000768 }],
};

describe('whoami', () => {
  it('reads the organisation from the API root', async () => {
    const f = mockFetch(ME);
    const me = await makeClient(f).whoami();
    expect(calls(f)[0]![0]).toBe(`${TEST_BASE_URL}/api/v1/auth/whoami`);
    expect(me).toEqual({
      organizationId: TEST_ORG_ID, organizationSlug: 'acme-org', organizationName: 'Acme',
      planTier: 'pro', entitledModules: ['evadr', 'webgrph'], credential: 'api_key', raw: ME,
    });
  });
});

describe('usage', () => {
  it('reads the period from activity/usage', async () => {
    const f = mockFetch(USED);
    const used = await makeClient(f).usage();
    expect(new URL(calls(f)[0]![0]).pathname).toBe(`${ORG_PREFIX}/activity/usage`);
    expect(used.gbUsed).toBe(0.000768);
    expect(used.gbLimit).toBe(10);
    expect(used.allowed).toBe(true);
    expect(used.byKindBytes).toEqual({ crawl: 727459, fetch: 12551 });
    expect(used.periods[0]!.gbUsed).toBe(0.000768);
  });

  it('has no limit on an unlimited plan', async () => {
    const used = await makeClient(mockFetch({ ...USED, gb_limit: null, gb_remaining: null })).usage();
    expect(used.gbLimit).toBeNull();
    expect(used.gbRemaining).toBeNull();
  });
});

describe('Kloakd.fromApiKey', () => {
  it('asks whoami without an organisation header, then acts for that organisation', async () => {
    const f = mockFetch(ME);
    const client = await Kloakd.fromApiKey({ apiKey: TEST_API_KEY, fetchImpl: f });
    expect(client.organizationId).toBe(TEST_ORG_ID);
    const headers = calls(f)[0]![1].headers as Record<string, string>;
    expect(headers['X-Kloakd-Organization']).toBeUndefined();
    expect(headers['Authorization']).toBe(`Bearer ${TEST_API_KEY}`);
    await client.usage();
    expect((calls(f)[1]![1].headers as Record<string, string>)['X-Kloakd-Organization']).toBe(TEST_ORG_ID);
  });

  it('throws AuthenticationError for a bad key', async () => {
    const f = mockFetch({ detail: { error: 'invalid_api_key', message: 'Invalid API key' } }, 401);
    await expect(Kloakd.fromApiKey({ apiKey: 'sk-live-nope', fetchImpl: f, maxRetries: 1 })).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('needs a key', async () => {
    await expect(Kloakd.fromApiKey({ apiKey: ' ' })).rejects.toThrow('apiKey is required');
  });
});

describe('a pipeline event', () => {
  it('has `type` as well as `eventType`, as the Python SDK names it', () => {
    const ev = parsePipelineEvent({ event_type: 'pipeline_step', stage_id: 'discovery' });
    expect(ev.type).toBe('pipeline_step');
    expect(ev.eventType).toBe('pipeline_step');
  });
});
