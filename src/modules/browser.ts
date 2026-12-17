/**
 * Browser sessions, and a Playwright-like page over them (0.9.0).
 *
 * A browser session is a real browser on Kloakd's crawlers, through a
 * residential exit, driven one step at a time (kobe-scraper
 * `api/v1/browser_sessions.py`: `POST/GET/DELETE …/browser/sessions[/{id}][/actions]`).
 *
 * `client.browser.page(...)` opens one and returns a `KloakdPage` with the
 * common calls of a Playwright `Page` (`goto`, `click`, `fill`, `type`,
 * `press`, `selectOption`, `title`, `url`, `screenshot`, `goBack`,
 * `waitForTimeout`, `close`), so moving a script off its own Playwright is
 * mostly an import change. Each call is one Kloakd step: Kloakd's own
 * browser does the work and sends none of the commands bot checks detect in
 * a client's own CDP connection.
 *
 * ```ts
 * const client = await Kloakd.fromApiKey({ apiKey: 'sk_live_...' });
 * const page = await client.browser.page('https://example.com');
 * await page.fill('input[name=q]', 'oolong');
 * await page.click('text=Search');
 * console.log(await page.title());
 * await page.close();
 * ```
 */
import type { HttpTransport } from '../_http.js';
import { KloakdError } from '../errors.js';
import { seg } from '../_params.js';

const SESSIONS = 'browser/sessions';
/** How long `open` waits for a browser still starting (ms). */
export const BROWSER_OPEN_WAIT_MS = 120_000;
let pollMs = 2_000;

/** For tests: the wait between polls of a session still starting. */
export function _setBrowserPollMs(ms: number): void {
  pollMs = ms;
}

/** A page as Kloakd sees it after a step. */
export interface BrowserLook {
  url?: string;
  title?: string;
  elements?: Array<Record<string, unknown>>;
  outline?: string;
  screenshot?: string;
  markdown?: string;
  [key: string]: unknown;
}

/** A step the browser could not do (`ok: false`); `page` is the look after it. */
export class BrowserStepError extends KloakdError {
  readonly page: BrowserLook;
  constructor(message: string, page?: BrowserLook, code = 'step_failed') {
    super(message, 0, code);
    this.name = 'BrowserStepError';
    this.page = page ?? {};
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * The step pays or deletes, so a person must approve it first in the Kloakd
 * dashboard (Browser sessions). Send the same step again with `approval_id`
 * once approved.
 */
export class ApprovalRequiredError extends BrowserStepError {
  readonly approvalId: string;
  readonly approval: Record<string, unknown>;
  constructor(approval: Record<string, unknown>, page?: BrowserLook) {
    const kind = (approval['kind'] as string | undefined) ?? 'this step';
    super(
      `${kind} needs a person's approval in the Kloakd dashboard (approval ${String(approval['approval_id'])})`,
      page,
      'needs_approval',
    );
    this.name = 'ApprovalRequiredError';
    this.approvalId = String(approval['approval_id'] ?? '');
    this.approval = approval;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** A sign-in waiting for a person (kobe-scraper `private_sign_in.public`); it holds no value. */
export interface SignInRequest {
  sign_in_id: string;
  status?: string;
  kind?: 'password' | 'code';
  fields?: string[];
  url?: string;
  domain?: string;
  asked_at?: number;
  [key: string]: unknown;
}

/**
 * A `signIn` step is waiting for a person to sign in privately: they type the
 * username and password, or the one-time code, in the Kloakd dashboard
 * (Browser sessions) or at `signInUrl` (a one-time link, when the step asked
 * for `link: true`). Kloakd types it into the page; the values never reach
 * your code. Call `signIn` again with `signInId` to wait more.
 */
export class SignInRequiredError extends BrowserStepError {
  readonly signInId: string;
  readonly signIn: SignInRequest;
  readonly signInUrl: string | undefined;
  readonly linkExpiresAt: number | undefined;
  constructor(raw: Record<string, unknown>) {
    const asked = (raw['needs_sign_in'] ?? {}) as SignInRequest;
    const url = raw['sign_in_url'] as string | undefined;
    super(
      `waiting for a person to sign in to ${asked.domain ?? 'the site'} at ${url ?? 'the Kloakd dashboard'} (sign-in ${String(asked.sign_in_id)})`,
      raw['page'] as BrowserLook | undefined,
      'needs_sign_in',
    );
    this.name = 'SignInRequiredError';
    this.signInId = String(asked.sign_in_id ?? '');
    this.signIn = asked;
    this.signInUrl = url;
    this.linkExpiresAt = raw['link_expires_at'] as number | undefined;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SignInOptions {
  /** A sign-in form (`password`, the default) or a one-time-code prompt (`code`). */
  kind?: 'password' | 'code';
  /** Wait again for a sign-in already asked for. */
  signInId?: string;
  /** How long the step waits for the person, in seconds (the API caps it). */
  waitS?: number;
  /** Also return a one-time `signInUrl` to send to the person who signs in. */
  link?: boolean;
}

function signInArgs({ kind = 'password', signInId, waitS, link }: SignInOptions): Body {
  if (kind !== 'password' && kind !== 'code') throw new TypeError('kind is "password" or "code"');
  return { ...(signInId ? { sign_in_id: signInId } : { kind }), wait_s: waitS, link: link || undefined };
}

export interface OpenSessionOptions {
  country?: string;
  idle_s?: number;
  deadline_s?: number;
  auto_dismiss?: boolean;
  session_artifact_id?: string;
  cdp?: boolean;
  cdp_protected?: boolean;
  /** How long to wait for a browser still starting (ms). */
  waitMs?: number;
  [key: string]: unknown;
}

/** A Playwright selector (CSS, `text=`, `xpath=`, `role=`), or an element number from the last look. */
export type Target = string | number;

type Body = Record<string, unknown>;

function compact(values: Body): Body {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && v !== null));
}

function checked(raw: Body): Body {
  if (raw['ok'] === false) {
    const page = raw['page'] as BrowserLook | undefined;
    if (raw['needs_approval']) throw new ApprovalRequiredError(raw['needs_approval'] as Body, page);
    if (raw['needs_sign_in']) throw new SignInRequiredError(raw);
    throw new BrowserStepError(String(raw['error'] ?? 'the step failed'), page);
  }
  return raw;
}

function stepBody(action: string, target: Target | undefined, args: Body): Body {
  const body: Body = { action, ...compact(args) };
  if (typeof target === 'number') body['ref'] = target;
  else if (typeof target === 'string') body['selector'] = target;
  return body;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `client.browser`: open, drive and close browser sessions. */
export class BrowserNamespace {
  constructor(private readonly _t: HttpTransport) {}

  /** Open a session (`POST …/browser/sessions`) and wait until it is ready. */
  async open(startUrl?: string, options: OpenSessionOptions = {}): Promise<Body> {
    const { waitMs = BROWSER_OPEN_WAIT_MS, ...rest } = options;
    let state = await this._t.request<Body>('POST', SESSIONS, compact({ start_url: startUrl, ...rest }));
    const connect = Object.fromEntries(Object.entries(state).filter(([k]) => k.startsWith('connect_')));
    const end = Date.now() + waitMs;
    while (state['status'] === 'starting' && Date.now() < end) {
      await sleep(pollMs);
      state = { ...(await this.get(String(state['session_id']))), ...connect };
    }
    return state;
  }

  async get(sessionId: string): Promise<Body> {
    return this._t.request<Body>('GET', `${SESSIONS}/${seg(sessionId)}`);
  }

  /**
   * One step (`POST …/{id}/actions`): observe, goto, click, type, press,
   * scroll, select, back, wait. Throws BrowserStepError or ApprovalRequiredError.
   */
  async step(sessionId: string, action: string, args: Body & { selector?: Target | undefined } = {}): Promise<Body> {
    const { selector, ...rest } = args;
    const raw = await this._t.request<Body>(
      'POST',
      `${SESSIONS}/${seg(sessionId)}/actions`,
      stepBody(action, selector as Target | undefined, rest),
    );
    return checked(raw);
  }

  /**
   * Have a person sign in privately at the page's sign-in form or one-time-code
   * prompt. Returns the answer with `signed_in` (which fields were filled, never
   * a value) and the new look. Throws SignInRequiredError while no one has
   * answered: share its `signInUrl` (with `link: true`) or point the person to
   * the dashboard, then call again with `signInId`.
   */
  async signIn(sessionId: string, options: SignInOptions = {}): Promise<Body> {
    return this.step(sessionId, 'sign_in', signInArgs(options));
  }

  /**
   * Keep the session's sign-in for the site (`url`, else the page's) as a saved
   * login; returns `saved_login` with the `session_artifact_id` to pass to `open`.
   */
  async saveLogin(sessionId: string, url?: string): Promise<Body> {
    return (await this.step(sessionId, 'save_login', { url }))['saved_login'] as Body;
  }

  async close(sessionId: string): Promise<Body> {
    return this._t.request<Body>('DELETE', `${SESSIONS}/${seg(sessionId)}`);
  }

  /** Open a session and return it as a KloakdPage. */
  async page(startUrl?: string, options: OpenSessionOptions = {}): Promise<KloakdPage> {
    return new KloakdPage(this, await this.open(startUrl, options));
  }
}

/** A Kloakd browser session with the common calls of a Playwright `Page`. */
export class KloakdPage {
  readonly sessionId: string;
  readonly state: Body;
  look: BrowserLook;
  readonly keyboard: { press: (key: string) => Promise<void> };

  constructor(private readonly _browser: BrowserNamespace, state: Body) {
    this.sessionId = String(state['session_id']);
    this.state = state;
    this.look = (state['page'] as BrowserLook | undefined) ?? {};
    this.keyboard = { press: async (key: string) => { await this.step('press', undefined, { key }); } };
  }

  private async step(action: string, target?: Target, args: Body = {}): Promise<Body> {
    const out = await this._browser.step(this.sessionId, action, { ...args, selector: target });
    this.look = (out['page'] as BrowserLook | undefined) ?? this.look;
    return out;
  }

  /** Go to `url`; returns the new look. */
  async goto(url: string): Promise<BrowserLook> {
    await this.step('goto', undefined, { url });
    return this.look;
  }

  async goBack(): Promise<BrowserLook> {
    await this.step('back');
    return this.look;
  }

  async reload(): Promise<BrowserLook> {
    return this.goto(this.url());
  }

  async click(target: Target): Promise<void> {
    await this.step('click', target);
  }

  /** Clear the field, then type `value` into it. */
  async fill(target: Target, value: string): Promise<void> {
    await this.step('type', target, { text: value, clear: true });
  }

  /** Type `text` after what the field holds. */
  async type(target: Target, text: string): Promise<void> {
    await this.step('type', target, { text, clear: false });
  }

  /** Focus the element (a click into it), then press `key`. */
  async press(target: Target, key: string): Promise<void> {
    await this.step('type', target, { text: '', clear: false });
    await this.step('press', undefined, { key });
  }

  /** Choose the option with this label (or value). */
  async selectOption(target: Target, value: string): Promise<string[]> {
    await this.step('select', target, { value });
    return [value];
  }

  async scroll(direction: 'up' | 'down' = 'down', target?: Target): Promise<void> {
    await this.step('scroll', target, { direction });
  }

  async waitForTimeout(timeoutMs: number): Promise<void> {
    await this.step('wait', undefined, { seconds: Math.max(0.1, timeoutMs / 1000) });
  }

  url(): string {
    return String(this.look.url ?? '');
  }

  async title(): Promise<string> {
    return String(this.look.title ?? '');
  }

  /** The page's visible text as Markdown. */
  async text(): Promise<string> {
    await this.step('observe', undefined, { markdown: true });
    return String(this.look.markdown ?? '');
  }

  /** The viewport as PNG bytes. */
  async screenshot(): Promise<Uint8Array> {
    await this.step('observe', undefined, { screenshot: true });
    const b64 = String(this.look.screenshot ?? '');
    const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }

  /** Look again: the page's numbered elements and outline. */
  async observe(): Promise<BrowserLook> {
    await this.step('observe');
    return this.look;
  }

  /** `client.browser.signIn` for this page; returns `signed_in`. */
  async signIn(options: SignInOptions = {}): Promise<Body> {
    return (await this.step('sign_in', undefined, signInArgs(options)))['signed_in'] as Body;
  }

  /** `client.browser.saveLogin` for this page. */
  async saveLogin(url?: string): Promise<Body> {
    return (await this.step('save_login', undefined, { url }))['saved_login'] as Body;
  }

  async close(): Promise<void> {
    await this._browser.close(this.sessionId);
  }
}
