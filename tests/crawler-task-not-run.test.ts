/**
 * Fetchyr's 503 for a task no crawler ran (kobe-scraper
 * modules/fetchyr/router.py `_not_run`, GAP-R1W-453): `detail` is an object
 * `{error: 'crawler_task_not_run', reason, message}`.
 */
import { ApiError, CrawlerTaskNotRunError, Kloakd } from '../src/index.js';
import { makeClient, mockFetch } from './helpers.js';

type Calls = { mock: { calls: unknown[][] } };

const notRun = (reason: string, message: string) =>
  mockFetch({ detail: { error: 'crawler_task_not_run', reason, message } }, 503);

const calls: Array<[string, (c: Kloakd) => Promise<unknown>]> = [
  ['authenticate', (c) => c.fetchyr.authenticate('acme', 'https://example.com/login')],
  ['detectForms', (c) => c.fetchyr.detectForms('https://example.com/')],
  ['fillForm', (c) => c.fetchyr.fillForm('https://example.com/', { q: 'x' })],
];

describe('503 crawler_task_not_run', () => {
  it.each(calls)('%s reads detail.message and detail.reason', async (_name, call) => {
    const fetch = notRun('no_crawler_free', 'No crawler was free to run this request; try again shortly');
    const err = await call(makeClient(fetch)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CrawlerTaskNotRunError);
    expect(err).toBeInstanceOf(ApiError);
    const e = err as CrawlerTaskNotRunError;
    expect([e.statusCode, e.code, e.reason, e.message]).toEqual([
      503,
      'crawler_task_not_run',
      'no_crawler_free',
      'No crawler was free to run this request; try again shortly',
    ]);
    expect((fetch as Calls).mock.calls).toHaveLength(1); // a POST: not sent again
  });

  it('a string detail is still an ApiError with its text', async () => {
    const fetch = mockFetch({ detail: 'authenticate did not run on a crawler' }, 503);
    const err = await makeClient(fetch).fetchyr.authenticate('acme', 'https://example.com/login').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(CrawlerTaskNotRunError);
    expect((err as ApiError).message).toBe('KLOAKD API error 503: authenticate did not run on a crawler');
  });
});
