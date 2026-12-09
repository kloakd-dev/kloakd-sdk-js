/**
 * KLOAKD SDK — Error hierarchy.
 *
 * All errors extend KloakdError, which extends the native Error class.
 * Every error carries statusCode and message.
 *
 * @example
 * ```typescript
 * import { RateLimitError, KloakdError } from 'kloakd-sdk';
 *
 * try {
 *   const result = await client.evadr.fetch('https://example.com');
 * } catch (e) {
 *   if (e instanceof RateLimitError) {
 *     await sleep(e.retryAfter * 1000);
 *   } else if (e instanceof KloakdError) {
 *     console.error(e.statusCode, e.message);
 *   }
 * }
 * ```
 */

export class KloakdError extends Error {
  readonly statusCode: number;
  /** The API's error code (`detail.error`), when it gave one; '' otherwise. */
  readonly code: string;

  constructor(message: string, statusCode: number, code = '') {
    super(message);
    this.name = 'KloakdError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class AuthenticationError extends KloakdError {
  constructor(message: string, code = '') {
    super(message, 401, code);
    this.name = 'AuthenticationError';
  }
}

/** 403 that is not about the plan: the key or user may not do this. */
export class ForbiddenError extends KloakdError {
  constructor(message: string, code = '') {
    super(message, 403, code);
    this.name = 'ForbiddenError';
  }
}

/**
 * 403 `not_entitled` (the plan does not include the module) or
 * `tier_access_denied` (the tier does not include the feature).
 */
export class NotEntitledError extends ForbiddenError {
  readonly module: string;
  readonly upgradeUrl: string;
  /** `tier_access_denied`: the feature the tier lacks; '' otherwise. */
  readonly feature: string;
  /** `tier_access_denied`: the organisation's tier and the tier the feature needs; '' otherwise. */
  readonly currentTier: string;
  readonly requiredTier: string;

  constructor(
    message: string,
    module: string,
    upgradeUrl = 'https://app.kloakd.dev/billing',
    opts: { code?: string; feature?: string; currentTier?: string; requiredTier?: string } = {},
  ) {
    super(message, opts.code ?? 'not_entitled');
    this.name = 'NotEntitledError';
    this.module = module;
    this.upgradeUrl = upgradeUrl;
    this.feature = opts.feature ?? '';
    this.currentTier = opts.currentTier ?? '';
    this.requiredTier = opts.requiredTier ?? '';
  }
}

/**
 * 429 `rate_limited`. Retried by the SDK after `retryAfter` seconds, except
 * the playground quota (`quotaExhausted`: the API gives `retry_after` 0 and no
 * `reset_at`, so waiting does not help), which carries `quotaUsed` and `quotaLimit`.
 */
export class RateLimitError extends KloakdError {
  readonly retryAfter: number;
  readonly resetAt: string;
  readonly quotaUsed: number | null;
  readonly quotaLimit: number | null;
  readonly upgradeUrl: string | null;

  constructor(
    message: string,
    retryAfter: number,
    resetAt = '',
    opts: { quotaUsed?: number | null; quotaLimit?: number | null; upgradeUrl?: string | null } = {},
  ) {
    super(message, 429, 'rate_limited');
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
    this.resetAt = resetAt;
    this.quotaUsed = opts.quotaUsed ?? null;
    this.quotaLimit = opts.quotaLimit ?? null;
    this.upgradeUrl = opts.upgradeUrl ?? null;
  }

  /** The playground quota is used up: retrying will not succeed. */
  get quotaExhausted(): boolean {
    return this.retryAfter === 0 && !this.resetAt;
  }
}

/**
 * 409 `concurrent_limit`: every work slot of the organisation is in use.
 *
 * Every metered call holds one slot while it runs (crawls and batches until
 * they finish). Slots per plan: Free 2, Starter 5, Pro 10, Pro+ 20,
 * Developer 50, Enterprise 100. Not retried: start again when one finishes.
 */
export class ConcurrencyLimitError extends KloakdError {
  /** The plan's slot count. */
  readonly concurrentLimit: number | null;
  /**
   * Crawls and batches running or queued. For the batch limit
   * (`createBatchJob`, `resumeBatchJob`) it is the API's `active_batches`:
   * the batches pending or running.
   */
  readonly activeCrawls: number | null;
  /** Other requests in flight. */
  readonly activeRequests: number | null;
  readonly tier: string;

  constructor(
    message: string,
    opts: { concurrentLimit?: number | null; activeCrawls?: number | null; activeRequests?: number | null; tier?: string } = {},
  ) {
    super(message, 409, 'concurrent_limit');
    this.name = 'ConcurrencyLimitError';
    this.concurrentLimit = opts.concurrentLimit ?? null;
    this.activeCrawls = opts.activeCrawls ?? null;
    this.activeRequests = opts.activeRequests ?? null;
    this.tier = opts.tier ?? '';
  }
}

/**
 * 409 `cost_acknowledgement_required`: the job's estimate needs the user's
 * consent and the request did not carry it. Start the job again with the
 * estimate's `estimateId` and `costAcknowledged: true`
 * (`webgrph.estimateCrawl` / `estimateCrawlExtract`, then `crawl` /
 * `crawlExtract`). The API refuses only dashboard sessions this way; API
 * keys are not refused.
 */
export class CostAcknowledgementRequiredError extends KloakdError {
  constructor(message: string) {
    super(message, 409, 'cost_acknowledgement_required');
    this.name = 'CostAcknowledgementRequiredError';
  }
}

/** The request field that acknowledges a robots.txt stop. */
export const ROBOTS_ACKNOWLEDGE_FIELD = 'robots_acknowledged_hosts';

/**
 * 409 `ROBOTS_DISALLOWED`: the site's robots.txt stopped the request, and
 * nothing was asked of the page. `reason` is `disallowed` (a rule forbids the
 * page; `rule` names it) or `unreadable` (the file could not be read: a 5xx,
 * a timeout or a dropped connection).
 *
 * To go past it, call again with the stopped host acknowledged:
 * `{ robotsAcknowledgedHosts: [err.host] }`. By naming the host you confirm
 * you have the right to access its content despite its robots.txt and accept
 * responsibility for doing so under the Terms; KLOAKD records each
 * acknowledgement (with `termsVersion`). It counts for that request only.
 * The SDK never acknowledges for you and does not retry this error.
 */
export class RobotsDisallowedError extends KloakdError {
  /** `disallowed` or `unreadable`. */
  readonly reason: string;
  /** The host to name in `robotsAcknowledgedHosts` (lower case, with its port when not the scheme's own). */
  readonly host: string;
  /** The robots.txt rule that stopped the page (for example `Disallow: /`); '' when there is none. */
  readonly rule: string;
  /** The page that was stopped. */
  readonly url: string;
  /** The page asked for, when the stop is where it redirected to; null otherwise. */
  readonly redirectedFrom: string | null;
  /** The terms version an acknowledgement is recorded against. */
  readonly termsVersion: string;
  /** The request field that acknowledges the stop (`robots_acknowledged_hosts`). */
  readonly acknowledgeField: string;

  constructor(
    message: string,
    opts: {
      reason?: string | undefined;
      host?: string | undefined;
      rule?: string | undefined;
      url?: string | undefined;
      redirectedFrom?: string | null | undefined;
      termsVersion?: string | undefined;
      acknowledgeField?: string | undefined;
    } = {},
  ) {
    super(message, 409, 'ROBOTS_DISALLOWED');
    this.name = 'RobotsDisallowedError';
    this.reason = opts.reason ?? '';
    this.host = opts.host ?? '';
    this.rule = opts.rule ?? '';
    this.url = opts.url ?? '';
    this.redirectedFrom = opts.redirectedFrom ?? null;
    this.termsVersion = opts.termsVersion ?? '';
    this.acknowledgeField = opts.acknowledgeField ?? ROBOTS_ACKNOWLEDGE_FIELD;
  }

  /** The robots.txt file could not be read (rather than disallowing the page). */
  get unreadable(): boolean {
    return this.reason === 'unreadable';
  }

  /**
   * The stop in an API detail object (the 409's `detail`, or the `data` of a
   * Parlyr chat `error` event); null when it is not a robots.txt stop.
   */
  static fromDetail(detail: Record<string, unknown> | null | undefined): RobotsDisallowedError | null {
    if (!detail || (detail['code'] ?? detail['error']) !== 'ROBOTS_DISALLOWED') return null;
    const str = (key: string): string | undefined => (typeof detail[key] === 'string' ? (detail[key] as string) : undefined);
    return new RobotsDisallowedError(str('message') ?? 'Stopped by robots.txt', {
      reason: str('reason'),
      host: str('host'),
      rule: str('rule'),
      url: str('url'),
      redirectedFrom: str('redirected_from') ?? null,
      termsVersion: str('terms_version'),
      acknowledgeField: str('acknowledge_field'),
    });
  }
}

/**
 * 503 `ROBOTS_CHECK_UNAVAILABLE`: KLOAKD could not read the site's robots.txt
 * because of a failure of its own, so nothing was fetched. There is nothing
 * to acknowledge. Retried by the SDK after `retryAfter` seconds (like
 * `BillingUnavailableError`); `RobotsExitsRefusedError` is not.
 */
export class RobotsCheckUnavailableError extends KloakdError {
  /** Why, when the API says (`exits_refused`); '' for KLOAKD's own capacity. */
  readonly reason: string;
  readonly host: string;
  readonly retryAfter: number;

  constructor(message: string, opts: { reason?: string; host?: string; retryAfter?: number } = {}) {
    super(message, 503, 'ROBOTS_CHECK_UNAVAILABLE');
    this.name = 'RobotsCheckUnavailableError';
    this.reason = opts.reason ?? '';
    this.host = opts.host ?? '';
    this.retryAfter = opts.retryAfter ?? 30;
  }
}

/**
 * 503 `ROBOTS_CHECK_UNAVAILABLE` with reason `exits_refused`: every one of
 * KLOAKD's exits refused to open a connection to the site, so its robots.txt
 * was not read and nothing was fetched. Not the site's answer and nothing to
 * acknowledge (`robotsAcknowledgedHosts` does not help). Not retried by the
 * SDK: the refusal is the exit providers' and does not pass in seconds.
 */
export class RobotsExitsRefusedError extends RobotsCheckUnavailableError {
  constructor(message: string, opts: { host?: string; retryAfter?: number } = {}) {
    super(message, { ...opts, reason: 'exits_refused' });
    this.name = 'RobotsExitsRefusedError';
  }
}

/** 402: a paid plan whose last payment failed (`payment_required`). */
export class PaymentRequiredError extends KloakdError {
  readonly upgradeUrl: string;

  constructor(message: string, upgradeUrl = 'https://app.kloakd.dev/settings/billing') {
    super(message, 402, 'payment_required');
    this.name = 'PaymentRequiredError';
    this.upgradeUrl = upgradeUrl;
  }
}

/** 429 `gb_exhausted`: the plan's GB and this period's top-ups are used up. Not retried. */
export class QuotaExceededError extends KloakdError {
  readonly tier: string;
  readonly upgradeUrl: string;

  constructor(message: string, tier = '', upgradeUrl = 'https://app.kloakd.dev/settings/billing') {
    super(message, 429, 'gb_exhausted');
    this.name = 'QuotaExceededError';
    this.tier = tier;
    this.upgradeUrl = upgradeUrl;
  }
}

/** 503 `billing_unavailable`: usage could not be checked, so nothing was started. Retried after `retryAfter` seconds. */
export class BillingUnavailableError extends KloakdError {
  readonly retryAfter: number;

  constructor(message: string, retryAfter = 30) {
    super(message, 503, 'billing_unavailable');
    this.name = 'BillingUnavailableError';
    this.retryAfter = retryAfter;
  }
}

export class UpstreamError extends KloakdError {
  constructor(message: string, code = '') {
    super(message, 502, code);
    this.name = 'UpstreamError';
  }
}

export class ApiError extends KloakdError {
  constructor(message: string, statusCode: number, code = '') {
    super(message, statusCode, code);
    this.name = 'ApiError';
  }
}

/**
 * 503 `crawler_task_not_run`: `fetchyr.authenticate`, `detectForms` or
 * `fillForm` did not run to its end on a crawler (kobe-scraper
 * modules/fetchyr/router.py `_not_run`). `message` is the API's
 * `detail.message`; `reason` its `detail.reason`: `no_crawler_free` (try
 * again shortly), `episode_overran`, `episode_task_failed` or `not_run`.
 * An `ApiError`; not retried (a `POST`).
 */
export class CrawlerTaskNotRunError extends ApiError {
  readonly reason: string;

  constructor(message: string, reason = '') {
    super(message, 503, 'crawler_task_not_run');
    this.name = 'CrawlerTaskNotRunError';
    this.reason = reason;
  }
}

/** A job the API handed off (202) or started (`fetchAsync`) ended as failed. */
export class JobFailedError extends KloakdError {
  readonly jobId: string;

  constructor(message: string, jobId: string) {
    super(message, 0);
    this.name = 'JobFailedError';
    this.jobId = jobId;
  }
}

/**
 * A job was still running when the SDK's wait ran out. Resume with its id:
 * `client.waitForHandoff(jobId)` for a hand-off, `evadr.waitForJob(jobId)`
 * for a fetch job, `webgrph.getCrawlStatus(jobId)` for a crawl.
 */
export class JobTimeoutError extends KloakdError {
  readonly jobId: string;

  constructor(message: string, jobId: string) {
    super(message, 0);
    this.name = 'JobTimeoutError';
    this.jobId = jobId;
  }
}

/**
 * A 202's `poll_url` is not on the configured base URL's origin. The poll
 * carries the API key, so the SDK does not follow it and sends nothing
 * there (GAP-SEC-37). A relative `poll_url` (what the API sends) is always
 * followed on the base URL.
 */
export class PollUrlRefusedError extends KloakdError {
  readonly pollUrl: string;
  /** The configured base URL's origin, the only one a poll goes to. */
  readonly allowedOrigin: string;

  constructor(pollUrl: string, allowedOrigin: string) {
    super(`Refusing to poll ${pollUrl}: not on ${allowedOrigin}`, 0, 'poll_url_refused');
    this.name = 'PollUrlRefusedError';
    this.pollUrl = pollUrl;
    this.allowedOrigin = allowedOrigin;
  }
}

/** FastAPI's 422 body: `detail` is a list of `{loc, msg, type}`. */
function validationMessage(items: unknown[]): string {
  return items
    .map((item) => {
      if (item === null || typeof item !== 'object') return String(item);
      const it = item as Record<string, unknown>;
      const loc = Array.isArray(it['loc']) ? (it['loc'] as unknown[]).join('.') : '';
      const msg = String(it['msg'] ?? it['message'] ?? JSON.stringify(it));
      return loc ? `${loc}: ${msg}` : msg;
    })
    .join('; ');
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Map an HTTP status code + body to the correct error subclass.
 * Used by the transport layer after every non-2xx response.
 *
 * The API puts its error in `detail`: a string, an object
 * `{error, message, ...}`, or (422) a list of validation errors; all are
 * read. A body that was not JSON is passed as `{ detail: <its text> }`.
 */
export function raiseForStatus(
  statusCode: number,
  body: Record<string, unknown>,
  headers?: { get(name: string): string | null },
): void {
  if (statusCode < 400) return;

  const rawDetail = body['detail'];
  const detailObj =
    rawDetail !== null && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
      ? (rawDetail as Record<string, unknown>)
      : body;
  const code = typeof detailObj['error'] === 'string' ? (detailObj['error'] as string) : '';
  const detail =
    (typeof rawDetail === 'string' && rawDetail ? rawDetail : undefined) ??
    (Array.isArray(rawDetail) && rawDetail.length > 0 ? validationMessage(rawDetail) : undefined) ??
    (typeof detailObj['message'] === 'string' ? (detailObj['message'] as string) : undefined) ??
    (typeof body['message'] === 'string' ? (body['message'] as string) : undefined) ??
    (code || `HTTP ${statusCode}`);
  const str = (key: string): string | undefined =>
    typeof detailObj[key] === 'string' ? (detailObj[key] as string) : undefined;
  const retryHeader = num(headers?.get('retry-after'));

  if (statusCode === 401) {
    throw new AuthenticationError(`Invalid or expired API key: ${detail}`, code);
  }
  if (statusCode === 402) {
    throw new PaymentRequiredError(detail, str('upgrade_url') ?? 'https://app.kloakd.dev/settings/billing');
  }
  if (statusCode === 403) {
    if (code === 'not_entitled') {
      throw new NotEntitledError(
        `Not entitled to this module: ${detail}`,
        str('module') ?? 'unknown',
        str('upgrade_url') ?? 'https://app.kloakd.dev/billing',
      );
    }
    if (code === 'tier_access_denied') {
      throw new NotEntitledError(detail, str('module') ?? '', str('upgrade_url') ?? 'https://app.kloakd.dev/billing', {
        code,
        feature: str('feature') ?? '',
        currentTier: str('current_tier') ?? '',
        requiredTier: str('required_tier') ?? '',
      });
    }
    throw new ForbiddenError(`Forbidden: ${detail}`, code);
  }
  if (statusCode === 409 && code === 'concurrent_limit') {
    throw new ConcurrencyLimitError(detail, {
      concurrentLimit: num(detailObj['concurrent_limit']),
      // The batch limit (kernel/jobs_runs_router.py _check_batch_concurrency) sends active_batches.
      activeCrawls: num(detailObj['active_crawls']) ?? num(detailObj['active_batches']),
      activeRequests: num(detailObj['active_requests']),
      tier: str('tier') ?? '',
    });
  }
  if (statusCode === 409 && code === 'cost_acknowledgement_required') {
    throw new CostAcknowledgementRequiredError(detail);
  }
  if (statusCode === 409 && code === 'ROBOTS_DISALLOWED') {
    // core/compliance/robots.py stop_detail.
    throw RobotsDisallowedError.fromDetail(detailObj) ?? new RobotsDisallowedError(detail);
  }
  if (statusCode === 429) {
    if (code === 'gb_exhausted') {
      throw new QuotaExceededError(detail, str('tier') ?? '', str('upgrade_url') ?? 'https://app.kloakd.dev/settings/billing');
    }
    const bodyRetry = num(detailObj['retry_after']);
    throw new RateLimitError(
      `Rate limit exceeded: ${detail}`,
      retryHeader ?? bodyRetry ?? 60,
      str('reset_at') ?? '',
      { quotaUsed: num(detailObj['quota_used']), quotaLimit: num(detailObj['quota_limit']), upgradeUrl: str('upgrade_url') ?? null },
    );
  }
  if (statusCode === 502) {
    throw new UpstreamError(`Upstream fetch failed: ${detail}`, code);
  }
  if (statusCode === 503 && code === 'billing_unavailable') {
    throw new BillingUnavailableError(detail, retryHeader ?? 30);
  }
  if (statusCode === 503 && code === 'crawler_task_not_run') {
    // modules/fetchyr/router.py _not_run (GAP-R1W-453).
    throw new CrawlerTaskNotRunError(detail, str('reason') ?? '');
  }
  if (statusCode === 503 && code === 'ROBOTS_CHECK_UNAVAILABLE') {
    // core/compliance/robots.py unavailable().
    const opts = { host: str('host') ?? '', retryAfter: retryHeader ?? num(detailObj['retry_after_s']) ?? 30 };
    if (str('reason') === 'exits_refused') throw new RobotsExitsRefusedError(detail, opts);
    throw new RobotsCheckUnavailableError(detail, { ...opts, reason: str('reason') ?? '' });
  }
  throw new ApiError(`KLOAKD API error ${statusCode}: ${detail}`, statusCode, code);
}
