/**
 * Browser sessions and KloakdPage (0.9.0): each Playwright-like call is one
 * step of kobe-scraper's `…/browser/sessions/{id}/actions`.
 */
import { ApprovalRequiredError, BrowserStepError, KloakdPage, SignInRequiredError } from '../src/index.js';
import { _setBrowserPollMs } from '../src/modules/browser.js';
import { makeClient, mockFetchSequence, ORG_PREFIX, TEST_BASE_URL } from './helpers.js';

type Call = [string, RequestInit];
const calls = (f: { mock: { calls: unknown[][] } }) => f.mock.calls as unknown as Call[];
const SESSIONS = `${TEST_BASE_URL}${ORG_PREFIX}/browser/sessions`;
const SID = 'abc123';
const LOOK = { url: 'https://shop.test/', title: 'Shop', elements: [], outline: '' };
const ok = (page: Record<string, unknown> = {}) => ({ body: { ok: true, page: { ...LOOK, ...page } } });

describe('KloakdPage', () => {
  it('opens a session and maps Playwright calls to steps', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const f = mockFetchSequence([
      { body: { session_id: SID, status: 'ready', page: LOOK }, status: 201 },
      ok(), ok(), ok(), ok(), ok(), ok(), ok(), ok(), ok(), ok(),
      ok({ screenshot: png }),
      { body: { status: 'closed' } },
    ]);
    const page = await makeClient(f).browser.page('https://shop.test/', { country: 'US' });
    expect(page).toBeInstanceOf(KloakdPage);
    expect(await page.title()).toBe('Shop');
    await page.goto('https://shop.test/search');
    await page.fill('input[name=q]', 'oolong');
    await page.type('#note', ' please');
    await page.click('text=Search');
    await page.click(4);
    await page.selectOption('select#size', 'Large');
    await page.press('#q', 'Enter');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    expect(Array.from(await page.screenshot())).toEqual([0x89, 0x50, 0x4e, 0x47]);
    await page.close();

    const c = calls(f);
    expect(c[0]![0]).toBe(SESSIONS);
    expect(JSON.parse(String(c[0]![1].body))).toEqual({ start_url: 'https://shop.test/', country: 'US' });
    const steps = c.slice(1, -1).map(([url, init]) => {
      expect(url).toBe(`${SESSIONS}/${SID}/actions`);
      return JSON.parse(String(init.body));
    });
    expect(steps).toEqual([
      { action: 'goto', url: 'https://shop.test/search' },
      { action: 'type', selector: 'input[name=q]', text: 'oolong', clear: true },
      { action: 'type', selector: '#note', text: ' please', clear: false },
      { action: 'click', selector: 'text=Search' },
      { action: 'click', ref: 4 },
      { action: 'select', selector: 'select#size', value: 'Large' },
      { action: 'type', selector: '#q', text: '', clear: false },
      { action: 'press', key: 'Enter' },
      { action: 'press', key: 'Escape' },
      { action: 'wait', seconds: 0.5 },
      { action: 'observe', screenshot: true },
    ]);
    expect(c[c.length - 1]![1].method).toBe('DELETE');
  });

  it('throws on a failed step, and names the approval a step needs', async () => {
    const f = mockFetchSequence([
      { body: { session_id: SID, status: 'ready', page: LOOK }, status: 201 },
      { body: { ok: false, error: "no element matches '#gone' on the page now", page: LOOK } },
      { body: { ok: false, needs_approval: { approval_id: 'ap1', kind: 'delete' }, page: LOOK } },
      ok(),
    ]);
    const client = makeClient(f);
    const page = await client.browser.page();
    await expect(page.click('#gone')).rejects.toBeInstanceOf(BrowserStepError);
    const err = await page.click('text=Delete account').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApprovalRequiredError);
    expect((err as ApprovalRequiredError).approvalId).toBe('ap1');
    const out = await client.browser.step(SID, 'click', { selector: 'text=Delete account', approval_id: 'ap1' });
    expect(out['ok']).toBe(true);
    expect(JSON.parse(String(calls(f)[3]![1].body))['approval_id']).toBe('ap1');
  });

  it('waits for a browser still starting and keeps the connect URL', async () => {
    _setBrowserPollMs(0);
    const f = mockFetchSequence([
      { body: { session_id: SID, status: 'starting', connect_url: 'wss://x' }, status: 202 },
      { body: { session_id: SID, status: 'starting' } },
      { body: { session_id: SID, status: 'ready', page: LOOK } },
    ]);
    const state = await makeClient(f).browser.open(undefined, { cdp: true });
    expect(state['status']).toBe('ready');
    expect(state['connect_url']).toBe('wss://x');
  });

  const ASKED = {
    sign_in_id: 'si_1', status: 'pending', kind: 'password',
    fields: ['username', 'password'], url: 'https://acme.test/login', domain: 'acme.test',
  };

  it('signs in privately: waits for a person, then returns what was filled', async () => {
    const f = mockFetchSequence([
      { body: { session_id: SID, status: 'ready', page: LOOK }, status: 201 },
      {
        body: {
          ok: false, error: 'waiting for a person to sign in', needs_sign_in: ASKED,
          sign_in_url: 'https://app.kloakd.dev/sign-in/si_1#token=t', link_expires_at: 1_800_000_000, page: LOOK,
        },
      },
      { body: { ok: true, signed_in: { sign_in_id: 'si_1', kind: 'password', username: true, password: true }, page: { ...LOOK, title: 'Account' } } },
      { body: { ok: true, saved_login: { session_artifact_id: 'art_9', domain: 'acme.test' }, page: LOOK } },
    ]);
    const page = await makeClient(f).browser.page();
    const err = await page.signIn({ link: true, waitS: 30 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignInRequiredError);
    expect(err).toBeInstanceOf(BrowserStepError);
    const e = err as SignInRequiredError;
    expect(e.code).toBe('needs_sign_in');
    expect(e.signInId).toBe('si_1');
    expect(e.signIn.domain).toBe('acme.test');
    expect(e.signInUrl).toBe('https://app.kloakd.dev/sign-in/si_1#token=t');
    expect(e.linkExpiresAt).toBe(1_800_000_000);
    expect(e.message).toContain('acme.test');

    const done = await page.signIn({ signInId: e.signInId });
    expect(done['password']).toBe(true);
    expect(await page.title()).toBe('Account');
    expect((await page.saveLogin())['session_artifact_id']).toBe('art_9');

    const steps = calls(f).slice(1).map(([, init]) => JSON.parse(String(init.body)));
    expect(steps).toEqual([
      { action: 'sign_in', kind: 'password', wait_s: 30, link: true },
      { action: 'sign_in', sign_in_id: 'si_1' },
      { action: 'save_login' },
    ]);
  });

  it('asks for a one-time code, names the dashboard without a link, and saves a login by URL', async () => {
    const f = mockFetchSequence([
      { body: { ok: false, needs_sign_in: { ...ASKED, kind: 'code' }, page: LOOK } },
      { body: { ok: true, signed_in: { sign_in_id: 'si_1', code: true }, page: LOOK } },
      { body: { ok: true, saved_login: { session_artifact_id: 'art_1' }, page: LOOK } },
    ]);
    const client = makeClient(f);
    const err = (await client.browser.signIn(SID, { kind: 'code' }).catch((x: unknown) => x)) as SignInRequiredError;
    expect(err.signInUrl).toBeUndefined();
    expect(err.message).toContain('Kloakd dashboard');
    const out = await client.browser.signIn(SID, { signInId: 'si_1' });
    expect((out['signed_in'] as Record<string, unknown>)['code']).toBe(true);
    expect((await client.browser.saveLogin(SID, 'https://acme.test/home'))['session_artifact_id']).toBe('art_1');
    expect(JSON.parse(String(calls(f)[0]![1].body))).toEqual({ action: 'sign_in', kind: 'code' });
    expect(JSON.parse(String(calls(f)[2]![1].body))).toEqual({ action: 'save_login', url: 'https://acme.test/home' });
    await expect(client.browser.signIn(SID, { kind: 'sms' as 'code' })).rejects.toBeInstanceOf(TypeError);
  });
});
