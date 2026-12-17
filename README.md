# kloakd-sdk

The official TypeScript/JavaScript SDK for the [KLOAKD](https://kloakd.dev) API.

- Node.js 18 or later (it uses the built-in `fetch`), or a modern browser.
- ESM and CommonJS builds with TypeScript types.

```bash
npm install kloakd-sdk
```

## Quick start

```typescript
import { Kloakd } from 'kloakd-sdk';

const client = new Kloakd({
  apiKey: process.env.KLOAKD_API_KEY!,
  organizationId: process.env.KLOAKD_ORG_ID!,
});

// Fetch a page (anti-bot handling is automatic).
const page = await client.evadr.fetch('https://example.com');
if (page.ok) console.log(page.statusCode, page.tierUsed, page.html?.length);
if (page.authRequired) console.log('Login needed; discovery', page.discoveryId);

// Extract structured data: one record per book on the list page.
const extraction = await client.kolektr.page('https://books.toscrape.com', {
  schema: { title: { selector: 'h3 a', attribute: 'title' }, price: '.price_color' },
  itemSelector: 'article.product_pod',
});
console.log(extraction.records); // [{ title: 'A Light in the Attic', price: '£51.77' }, ...]
```

## Your organisation and data use

Every route takes your organisation's id. `Kloakd.fromApiKey` asks the API
which organisation the key acts for, so the key is all you need; `whoami()`
and `usage()` are not metered:

```typescript
const client = await Kloakd.fromApiKey({ apiKey: process.env.KLOAKD_API_KEY! }); // GET /api/v1/auth/whoami
const me = await client.whoami();
console.log(me.organizationId, me.planTier, me.entitledModules);

const used = await client.usage(); // GET activity/usage
console.log(used.gbUsed, used.gbLimit, used.gbRemaining, used.byKindBytes);
```

`planTier` is the billing tier every route applies. `gbLimit` and
`gbRemaining` are null on an unlimited plan; `allowed` is false when new
work would be refused (`reason`, for example `gb_exhausted`). An invalid
key throws `AuthenticationError`.

## Options

| Option | Default | |
|---|---|---|
| `apiKey` | required | Your API key. |
| `organizationId` | required | Your organisation id. |
| `baseUrl` | `https://api.kloakd.dev` | |
| `timeout` | `100` | Per-request timeout in **seconds**. Above the API's 85 s synchronous wait, so a long request gets the API's 202 hand-off instead of timing out. Event streams have no timeout. |
| `maxRetries` | `3` | Retries of a failed request (see below). |

## Long requests (202 hand-off)

A synchronous route still running after about 85 s answers 202 and keeps
working as a job. These methods follow the job and return the same result
as a direct answer: `evadr.fetch`, `kolektr.page` / `pageAll`,
`fetchyr.authenticate`, `detectForms`, `fillForm`, `detectMfa`,
`nexus.analyze`, `synthesize`. Each takes `pollIntervalMs`
(default 3000, backing off to 15 s) and `pollTimeoutMs` (default 15 minutes).

When the wait runs out the SDK throws `JobTimeoutError`; its `jobId` lets you
resume:

```typescript
import { JobTimeoutError } from 'kloakd-sdk';

try {
  await client.kolektr.page(url, { pollTimeoutMs: 60_000 });
} catch (e) {
  if (e instanceof JobTimeoutError) {
    const result = await client.waitForHandoff(e.jobId);   // or client.getHandoff(e.jobId)
  }
}
```

A fetch handed off by `evadr.fetch` is resumed with `client.evadr.waitForJob(jobId)`.

## Crawling

A crawl maps the site's pages and links; crawl-extract also returns the items on each page as rows.

### Estimate, then start

Before starting, ask the API what the crawl would do. The estimate is not
metered. It gives the depth and page cap after clamping to your plan, the
pages the site seems to have (`site`, with `estPages.source`), the pages the
crawl would fetch, a duration range, the data use against what your plan has
left, and any warning. Start with the same options when it suits you; change
`maxDepth` / `maxPages` and estimate again when it does not.

```typescript
const est = await client.webgrph.estimateCrawl('https://example.com', { maxDepth: 2, maxPages: 100 });
console.log(est.maxDepth, est.maxPages, est.estPages, est.estDurationS, est.estGb, est.gbRemaining);
if (est.warning) console.log(est.warning);
if (!est.willExhaustQuota) {
  const crawl = await client.webgrph.crawl('https://example.com', { maxDepth: est.maxDepth, maxPages: est.maxPages });
}

// The same for crawl-extract (needs Kolektr):
const ex = await client.webgrph.estimateCrawlExtract('https://shop.example/', { maxPages: 50, extract: { entityType: 'product' } });
```

`timeBudgetS` is the time budget the crawl will use. A running crawl's
status (`CrawlResult`, `CrawlExtractStatus`) carries `timeBudgetS`,
`elapsedS` and `estRemainingS` once the crawl has reported them.

### Extras, data limit and consent

A page's extras (`images`, `media` for video and audio, `fonts`,
`stylesheets` and `tracking`) are **not loaded by default**; the page's
content (the document, its scripts and its data) always is. Ask for an extra
per job with `includeResources`. With `captureMode: 'visual'`, images and
stylesheets are included automatically: pass `captureMode` to the estimate
too, and its `includeResourcesLocked` lists the extras that cannot be
turned off (`includeResources` is then the effective set). The same
option, off by default, is on `evadr.fetch`, `evadr.fetchAsync` /
`evadr.fetchStream`, `kolektr.page` / `kolektr.pageAll` and
`kolektr.extractHtml`:

```typescript
await client.evadr.fetch('https://example.com', { includeResources: ['images'] });
await client.kolektr.page('https://example.com', { schema: { title: 'h1' }, includeResources: ['stylesheets'] });
```

The estimate shows what the job would use
with your choice (`data.totalMb`), what loading every extra would use
(`data.totalMbAllResources`) and what each extra left out saves
(`data.savingByCategoryMb`).

```typescript
const est = await client.webgrph.estimateCrawl('https://example.com', { maxPages: 100, includeResources: ['images'] });
console.log(est.data?.source, est.data?.totalMb, est.data?.savingByCategoryMb);
console.log(est.shareOfRemaining, est.risks, est.suggestedMaxDataMb);

const crawl = await client.webgrph.crawl('https://example.com', {
  maxPages: 100,
  includeResources: ['images'],
  maxDataMb: est.suggestedMaxDataMb ?? undefined, // stop at this much data
  estimateId: est.estimateId ?? undefined,
  costAcknowledged: est.consentRequired,          // the user accepted the estimate
});
```

- `data.source` says where the page weight came from: `site_profile`
  (pages of the site measured before), `root_page` (the start page) or
  `typical`. Ranges have `typical` and `high` (`totalMb` also `low`).
- `shareOfRemaining` is the share of your remaining allowance the job may
  use (0.04 is 4%); `consentRequired` is true when the high end reaches the
  consent threshold (10% by default) or the job may use up the allowance.
- **Consent**: a job started from a dashboard session whose estimate needs
  consent is refused with `CostAcknowledgementRequiredError` (409
  `cost_acknowledgement_required`) unless it carries the `estimateId` (valid
  30 minutes) and `costAcknowledged: true`. Requests made with an API key are
  not refused, so that scripts keep working; send both anyway to have the
  acknowledgement kept on the job's record.
- **Data limit**: `maxDataMb` stops the job once it has used that much data.
  No new page is started, the pages in flight finish, and the job ends
  partial with `partialReason` `data_limit` ("Stopped at your data limit of
  N MB. Continue with a higher limit to fetch more."). Without `maxDataMb`
  there is no per-job limit. Continue with a higher one:
  `continueCrawl(crawlId, { maxDataMb: 200 })` (or `continueCrawlExtract`).
- The status (`CrawlResult`, `CrawlExtractStatus`) carries `dataUsedMb`,
  `maxDataMb` and `includeResources`.

### Map first, then choose

`webgrph.mapSite(url, { maxUrls })` lists the URLs a site's robots.txt,
sitemaps and start page give, as a tree by path, without fetching the
pages themselves (metered like a crawl, with the same entitlement). Crawl
the branches you want with `includePaths`, or exact pages with `urls`:

```typescript
const map = await client.webgrph.mapSite('https://shop.example/', { maxUrls: 5000 });
console.log(map.source, map.totalUrls, map.truncated, map.dataUsedMb);
for (const b of map.branches) console.log(b.path, b.urlCount, b.children.length);

await client.webgrph.startCrawlExtract('https://shop.example/', { includePaths: ['/products/'] });
// Try one page first:
await client.webgrph.startCrawlExtract('https://shop.example/', { urls: ['https://shop.example/'] });
```

The branches are at most 3 levels deep, each level sorted by `urlCount` and
capped at 50 (the rest grouped as `other`). `urls` must be on the same
registrable domain as `url` and are capped at `maxPages`; links are not
followed. `includePaths` keeps the crawl to links under those prefixes (the
root is always fetched). Both are kept when the job is continued.

```typescript
// Discover a site's pages (waits for the crawl to finish).
const crawl = await client.webgrph.crawl('https://example.com', { maxPages: 50 });
console.log(crawl.status, crawl.totalPages, crawl.pages.map((p) => p.url));

// Discover, fetch and extract every page.
const site = await client.crawl('https://example.com', {
  maxPages: 20,
  extractSchema: { title: 'css:h1' },
});
for (const p of site.pages) if (p.ok) console.log(p.url, p.structuredData);

// One record per item on each page: every record is in p.records.
const lists = await client.crawl('https://books.toscrape.com', {
  maxPages: 5,
  extractSchema: { title: 'css:h3 a', price: '.price_color' },
  extractItemSelector: 'article.product_pod',
});
```

`maxDepth` and `maxPages` are optional; unset, they are not sent and the API
uses your tier's defaults. `client.crawl` records a page that fails on that page, but stops
and throws on payment, quota, billing, entitlement, authentication and
rate-limit errors. `client.crawlStream` yields the same work as progress
events (`discovery_started`, `discovery_complete`, `page_fetching`,
`page_fetched`, `page_failed`, `crawl_complete`); these are made by the SDK.

### Held, partial and continued crawls

A crawl can end three ways that are not a failure:

```typescript
const crawl = await client.webgrph.crawl('https://example.com');

if (crawl.held) {
  // Status held_quota: the plan has no quota left. The crawl is paused, not
  // failed, and resumes under the same id when quota returns.
  console.log(crawl.message);
  const later = await client.webgrph.waitForCrawl(crawl.crawlId); // after a top-up or upgrade
} else if (crawl.isPartial && crawl.resumable) {
  // It stopped at its time budget with pages left.
  console.log(crawl.partialReason, crawl.pagesFetched, 'of', crawl.pagesDiscovered);
  await client.webgrph.continueCrawl(crawl.crawlId);              // 202
  const rest = await client.webgrph.waitForCrawl(crawl.crawlId);
}
```

- **Held** (`held` true, `status` `held_quota`): returned at once, never
  thrown, with `ok` false, `error` null and no pages loaded. `crawlAll`
  yields no pages; `client.crawl` returns a `SiteCrawlResult` with `held`
  true and fetches nothing. If quota does not return within 30 days the
  crawl ends `failed` (`errorCode` `held_quota_expired`), and the wait
  throws `JobFailedError` like any failed crawl.
- **Partial** (`isPartial` true): the crawl stopped before asking for every
  page it found; `partialReason` is `time_budget`, `max_pages` or `error`.
  `pagesDiscovered`, `pagesFetched` and `pagesUnfetched` say what it covered.
  These are null until the crawl has reported them.
- **Continue**: `continueCrawl` works only when `resumable` is true. Any
  other crawl (not resumable, still running, already continuing, unknown) is
  a 409 `ApiError`.
- **Continue with more**: `continueCrawl(crawlId, { maxPages, maxDepth })`
  raises the limits (clamped to your plan); a crawl that stopped at
  `max_pages` can be continued with a larger `maxPages`. A lower value is a
  422 (`continue_cannot_lower`). Estimate first with `estimateCrawl`.
  `continueCrawlExtract(jobId, { maxPages, maxDepth, maxDataMb })` does the
  same for a crawl-extract job and extracts the new pages. The API answers
  202 with the job's new `limits`, its `links` and, when it sends them,
  `timeBudgetS`, `elapsedS` and `maxDataMb`. It refuses with 409
  `continue_needs_more_pages` (stopped at `max_pages`: give a larger
  `maxPages`), 409 `continue_needs_more_data` (stopped at its data limit:
  give a larger `maxDataMb`), 409 `not_continuable`, 409
  `already_continuing`, or 422 `continue_cannot_lower` (`ApiError.code`).

Each `PageNode` has `fetchStatus` (`fetched`, `unfetched` or `not_requested`)
and `fetchError`.

### Crawl pages

`client.webgrph.getCrawlPages(crawlId, { cursor, limit, includeGrouping })`
returns one page of the crawl's tree; pass `nextCursor` back for the next, or
call `crawlAllPages(crawlId, { limit, includeGrouping })` for all of them.

- `limit` is 1–1000 (the SDK sends 500 when unset; the API's own default is
  100). Outside that range the SDK throws `RangeError` before sending.
- A cursor that is not the API's `nextCursor` (a non-negative integer) is a 422.
- By default every page the crawl found is listed, fetched or not, each under
  the page it was found on, and `total` matches the crawl's `totalPages`.
  Whether a page was fetched is its `fetchStatus` (`fetched`, `unfetched`
  with `fetchError`, or `not_requested`). `includeGrouping: true`
  also lists the tree's display-only grouping folders (`isGrouping` true on
  those nodes); they were never fetched. `webgrph.crawl(url, { includeGrouping: true })`
  loads its pages that way.
- `totalPages` and `maxDepthReached` on a crawl count the pages it found
  (not the grouping folders); `pagesFetched` and `pagesUnfetched` say how
  many of them were fetched, so `totalPages` can be larger than
  `pagesFetched` (a page found but not fetched, for example at `maxPages`).

```typescript
const { nodes, nextCursor, total } = await client.webgrph.getCrawlPages(crawlId, { limit: 1000 });
const tree = await client.webgrph.crawlAllPages(crawlId, { includeGrouping: true });
const folders = tree.filter((n) => n.isGrouping);
```

`client.webgrph.crawlStream(url)` streams the API's own pipeline events
(`eventType`, `stageId`, `status`, `message`, `progressPct`, `metadata`,
`error`, `sequence`, plus `crawlId`). `type` is the same as `eventType`,
under the name the Python SDK uses.

## Crawl, extract and download

One job crawls a site, extracts every page and keeps the rows for download.
It needs a plan with Kolektr, and a live key (a test key is refused).

```typescript
const job = await client.webgrph.startCrawlExtract('https://shop.example/', {
  maxPages: 200,
  extract: { fields: ['title', 'price'] },
});

const done = await client.webgrph.waitForCrawlExtract(job.jobId);
console.log(done.status, done.progress.items, done.shapes);

// Rows, 100 a page by default (1–1000), following next_cursor:
for await (const row of client.webgrph.iterCrawlExtractResults(job.jobId, { kind: 'item' })) {
  console.log(row.pageUrl, row.data);
}

// The whole set as a file (json, ndjson or csv), streamed to disk:
const saved = await client.webgrph.downloadCrawlExtract(job.jobId, 'rows.csv', { format: 'csv' });
console.log(saved.bytes, saved.jobStatus);
```

`crawlExtract(url, options)` starts the job and waits for it; a failed job
throws `JobFailedError`, a cancelled one is returned, and so is one whose
crawl is held for quota (`held` true; wait again with `waitForCrawlExtract`
when quota returns). The status has a `crawl` object saying what the crawl
covered (`status`, `isPartial`, `partialReason`, `pagesDiscovered`,
`pagesFetched`, `pagesUnfetched`, `cancelled`, `rootUnfetched`).
`exportCrawlExtract` returns the response body as a `ReadableStream` (`body`,
`contentType`, `filename`, `jobStatus`, `crawl`) for runtimes without a file
system; `downloadCrawlExtract` needs Node. An export of a job that is still
running, or that failed, holds the rows written so far: check `jobStatus`,
and `crawl.isPartial` for a crawl that did not cover the whole site (`crawl`
is read from the `X-Crawl-*` headers; a value the API left out is null).
`getCrawlExtractPages` lists each page with its status and method;
`cancelCrawlExtract` stops a job (409 once it has ended). Exports have no
per-request timeout.

`client.exportBatchJob(batchJobId, { format })` and
`client.downloadBatchJob(batchJobId, path, { format })` do the same for a
batch job's results. The batch export does not say the job's state:
`jobStatus` and `crawl` are null there.

## A fetched page from History

`client.getArtifact(artifactId)` returns a stored page's metadata (`id`,
`type`, `url`, `createdAt`, `sizeBytes`, `contentType`, `finalUrl`,
`statusCode`, `verified`, `contentUrl`). `type` is `FETCHED_CONTENT`, or
`DEGRADED_FETCHED_CONTENT` for a page fetched in a degraded way.
`client.downloadArtifact(artifactId)` returns the raw HTML as a
`Uint8Array` (the API sends `text/html; charset=utf-8` as an attachment
named `<host>-<id8>.html`). Treat the HTML as untrusted: do not render it
outside a sandbox.

Only your organisation's fetched pages are served. Both calls raise
`ApiError`: 404 (`Artifact not found`) for a login session or cookie
artifact, another organisation's artifact, an unknown id, or (download)
an artifact with no HTML; 403 for the wrong organisation; 422 for an id
that is not a UUID.

```typescript
const meta = await client.getArtifact(artifactId);
const html = new TextDecoder().decode(await client.downloadArtifact(artifactId));
```

## Batch jobs

A batch extracts a list of URLs, one item per URL, and holds one work slot
until it ends. It needs a live key (a test key is refused with 403).

`entityType` and `fields` ask the AI extractor for items of that kind: it
decides the field names itself, and may not use yours. For exact fields,
give CSS selectors instead:
`{ extractionConfig: { selectors: { title: 'h1', price: '.price' } } }`.

```typescript
const batch = await client.createBatchJob(
  ['https://shop.example/p/1', 'https://shop.example/p/2'],
  { entityType: 'products', fields: ['name', 'price'] },
);

await client.pauseBatchJob(batch.id);   // items already running finish; the rest wait
await client.resumeBatchJob(batch.id);  // the waiting items are queued again, each once
const state = await client.getBatchJob(batch.id);  // status, totalItems, completedItems, message

const page = await client.getBatchJobResults(batch.id, { limit: 100, offset: 0 });
for (const item of page.results) console.log(item.url, item.status, item.extractedData);

await client.cancelBatchJob(batch.id);  // items not yet ended are cancelled; finished ones keep their results
```

- `status` is `pending`, `running`, `paused`, `held_quota`, `completed`,
  `failed` or `cancelled`. Only a running batch can be paused, only a
  paused one resumed, and a batch that has completed or failed cannot be
  cancelled: the API answers 409 and the SDK throws `ApiError` with `code`
  `invalid_batch_transition` (the message names the batch's status).
- Repeating a call is not an error: pausing a paused batch, resuming a
  running one and cancelling a cancelled one answer the batch as it is.
- `resumeBatchJob` can throw a 503 `ApiError` with `code` `dispatch_failed`:
  the items could not be queued and the batch is paused again, so call it
  again. `createBatchJob` throws the same when the batch could not be
  queued; nothing was started. Neither is retried by the SDK.
- Creating or resuming over the plan's running batches throws
  `ConcurrencyLimitError`; more URLs than the plan's page limit is a 413
  `ApiError` with `code` `batch_too_large`.
- `listBatchJobs({ page, pageSize })` lists the organisation's batches,
  newest first. `exportBatchJob` and `downloadBatchJob` (above) give the
  rows as a file.

## Unified scrape

`client.unifiedScrape(url, opts)` lets the API choose how to scrape a URL:
level 1 (direct extraction) or level 2 (the Strategy Engine), escalating
when the first fails. It needs a live key whose plan has Kolektr and Nexus
(403 `test_key_not_allowed` or `module_not_entitled` otherwise).

```typescript
const scrape = await client.unifiedScrape('https://shop.example/list', {
  prompt: 'product names and prices',
  mode: 'auto',                      // or 'level1', 'level2'
  schema: { name: 'product name', price: 'price' },
});
if (scrape.authRequired) {
  // The URL is behind a login: nothing was scraped. scrape.discoveryId names the auth-chain discovery.
} else if (scrape.status === 'failed') {
  // The scrape failed. success is still true and there is no error text;
  // jobId names no stored job (getUnifiedScrape would be a 404).
} else {
  const job = await client.getUnifiedScrape(scrape.jobId);  // status, level, progress, result, escalationPath
}
```

Check `status`: when the scrape fails the API still answers with `success`
true and `status` `'failed'`, without the error text, and that answer's
`jobId` names no stored job, so `getUnifiedScrape` on it is a 404
(`ApiError`).

Options: `prompt`, `mode`, `schema`, `options`, `context`, `constraints`,
`sessionArtifactId` (a login session), and `pollIntervalMs` /
`pollTimeoutMs` for a request the API hands off (202), which is followed
like every other long request.

## Login sessions

To crawl or fetch behind a login, create a session and pass its id as
`sessionArtifactId`.

```typescript
// From cookies exported from your own browser: ready at once (201).
const session = await client.fetchyr.startLoginSession('https://site.example/account', {
  method: 'cookies',
  cookies: [{ name: 'sid', value: process.env.SITE_SID!, domain: '.site.example' }],
  userAgent: 'Mozilla/5.0 ...', // the user agent of the browser the cookies came from
});
console.log(session.status, session.sessionArtifactId, session.cookiesKept, session.cookiesDropped);

// Or interactively (the default): the API answers 202 with what to do next.
const started = await client.fetchyr.startLoginSession('https://site.example/account');
console.log(started.status, started.discoveryId, started.next);

// A session lives 8 hours. Is it still usable?
const state = await client.fetchyr.getSession(session.sessionArtifactId!);
if (state.status === 'paused') {
  console.log(state.pauseReason, state.pauseMessage);
  await client.fetchyr.resumeSession(state.artifactId); // 409 if it is not paused, or the site signed it out
}
```

## Extraction schemas

`schema` (and `extractSchema`) accepts:

- the shorthand `{ field: 'css:selector' }` (the `css:` prefix is optional);
- a list of fields: `[{ name: 'title', selector: 'h1', attribute: 'title', type: 'text' }]`;
- the full spec: `{ fields: [...], itemSelector: 'li.item', pagination: true, maxPages: 5 }`.

A shorthand value may also be `{ selector, attribute, type }`:
`{ link: { selector: 'a', attribute: 'href' }, tags: { selector: '.tag', type: 'list' } }`.

### One record per item: `itemSelector`

On a list page, `itemSelector` (CSS, sent as `schema_spec.item_selector`) makes
one record per element it matches, and each field's selector is read inside
that element:

- the first match gives the value; a field with `type: 'list'` gives every match;
- `attribute` reads that attribute instead of the text;
- a field with no match in an item is `null`;
- a field without a selector is read from the item element itself.

```typescript
const { records } = await client.kolektr.page('https://books.toscrape.com', {
  schema: {
    title: { selector: 'h3 a', attribute: 'title' },
    price: 'css:p.price_color',
    link: { selector: 'h3 a', attribute: 'href' },
  },
  itemSelector: 'article.product_pod',
});
// 20 records, one per book.
```

It works with every schema form, with `kolektr.extractHtml(html, url, { schema, itemSelector })`,
and as `extractItemSelector` in `client.crawl`. Without it the response is
unchanged: the field selectors run against the whole page and give one record.
The SDK throws before sending for an empty item selector, or one with no
schema or no fields; the API answers invalid CSS with a 422 (`ApiError`).

## Chat (Parlyr)

```typescript
const turn = await client.parlyr.chat('session-1', 'Get the products from example.com');
console.log(turn.response, turn.interpretation, turn.results);
if (!turn.ok) console.error(turn.errors);

for await (const event of client.parlyr.chatStream('session-1', 'Now only the ones under $20')) {
  console.log(event.type, event.content, event.data);
}
```

Event types: `thinking`, `interpretation`, `progress`, `results`, `error`,
`warning`, `auth_required`, `mfa_required`, `clarification`, `export_ready`,
`text`.

## robots.txt

KLOAKD reads a site's robots.txt before it asks for a page. When the file
disallows the page, or cannot be read (a 5xx, a timeout, a dropped
connection), the call stops with `RobotsDisallowedError` (409
`ROBOTS_DISALLOWED`) and nothing is requested from the page. A missing
robots.txt (404) allows everything.

To go past a stop, call again with the stopped host in
`robotsAcknowledgedHosts` (sent as `robots_acknowledged_hosts`):

```typescript
import { RobotsDisallowedError } from 'kloakd-sdk';

const url = 'https://www.reddit.com/r/Python/';
try {
  await client.evadr.fetch(url);
} catch (err) {
  if (!(err instanceof RobotsDisallowedError)) throw err;
  console.log(err.reason, err.host, err.rule); // 'disallowed' 'www.reddit.com' 'Disallow: /'
  // Only if you have the right to access this content despite its robots.txt:
  await client.evadr.fetch(url, { robotsAcknowledgedHosts: [err.host] });
}
```

By naming a host you confirm you have the right to access its content despite
its robots.txt and accept responsibility for doing so under the Terms. KLOAKD
records each acknowledgement it uses (who, the organisation, the host, the
reason shown and the terms version, `err.termsVersion`). It applies to that
request and those exact hosts only: nothing is remembered, so the next call
is stopped again unless it names the host too. Give bare host names as the
error's `host` gives them (`www.example.com`, with a port only when it is not
the scheme's own), at most 50; the API answers 422 otherwise. The SDK never
acknowledges for you and does not retry a stop. `err.unreadable` is true when
the file could not be read rather than disallowing the page;
`err.redirectedFrom` is set when the page you asked for redirected to the
stopped one.

These calls take `robotsAcknowledgedHosts`:

| Call | Route |
|---|---|
| `evadr.fetch`, `fetchAsync`, `fetchStream`, `scan`, `profile` | `evadr/fetch`, `evadr/fetch/async`, `evadr/scan`, `evadr/profile` |
| `kolektr.page`, `pageAll` | `kolektr/extract` |
| `kolektr.extractAllApiData` | `kolektr/api-data/{endpoint}/extract-all` (in the query string) |
| `webgrph.startCrawl`, `crawl`, `crawlAll`, `crawlStream`, `continueCrawl` | `webgrph/crawl`, `webgrph/crawl/{id}/continue` |
| `webgrph.estimateCrawl`, `estimateCrawlExtract`, `mapSite`, `readerView` | `webgrph/crawl/estimate`, `webgrph/crawl-extract/estimate`, `webgrph/map`, `webgrph/reader-view` |
| `webgrph.startCrawlExtract`, `crawlExtract`, `continueCrawlExtract` | `webgrph/crawl-extract`, `webgrph/crawl-extract/{job_id}/continue` |
| `skanyr.sync` | `skanyr/sync` |
| `parlyr.chat`, `chatStream` | `parlyr/chat` |
| client `unifiedScrape`, `createBatchJob`, `crawl`, `crawlStream` | `scraping/unified`, `batch-jobs` (the client crawl sends it with the crawl and each page's fetch and extraction) |

Where the stop is found after the call was accepted, it is not thrown as
`RobotsDisallowedError`:

- `parlyr.chat`: the turn ends with an `error` event whose `data` is the stop;
  read it with `RobotsDisallowedError.fromDetail(event.data)`.
- A crawl's start page that redirects to a stopped page: the crawl fails
  (`webgrph.crawl` / `waitForCrawl` throw `JobFailedError`) and its status
  has `error_code` `ROBOTS_DISALLOWED`. Pages a crawl leaves out for robots.txt are
  counted in the `robots` field of `webgrph.getCrawlStatus`.
- A batch item: the item fails with `ROBOTS_DISALLOWED` in its error.
- A fetch or extraction handed off as a job (202) and stopped there:
  `JobFailedError`.
- The client `crawl`: a page stopped by robots.txt is a failed page.

Two 503 answers are not stops and cannot be acknowledged:

- `RobotsCheckUnavailableError` (503 `ROBOTS_CHECK_UNAVAILABLE`): KLOAKD could
  not read the robots.txt because of a failure of its own; nothing was
  fetched. Retried after `retryAfter` seconds.
- `RobotsExitsRefusedError` (the same 503 with `reason` `exits_refused`; it
  extends `RobotsCheckUnavailableError`): every one of KLOAKD's network exits
  refused to connect to the site, so its robots.txt could not be read and
  nothing was fetched. Not retried.

## Modules

| Namespace | Methods |
|---|---|
| `evadr` | `fetch`, `fetchAsync`, `waitForJob`, `fetchStream`, `getJob`, `jobEvents`, `analyze`, `scan`, `profile`, `listVendors`, `listProxies`, `storeProxy`, `deleteProxy` |
| `webgrph` | `startCrawl`, `crawl`, `crawlAll`, `crawlStream`, `getCrawlStatus`, `waitForCrawl`, `continueCrawl`, `cancelCrawl`, `crawlEvents`, `getCrawlPages`, `crawlAllPages`, `startCrawlExtract`, `crawlExtract`, `getCrawlExtract`, `waitForCrawlExtract`, `getCrawlExtractResults`, `iterCrawlExtractResults`, `crawlExtractAllResults`, `getCrawlExtractPages`, `exportCrawlExtract`, `downloadCrawlExtract`, `cancelCrawlExtract`, `readerView`, `detectedApis`, `listSessions`, `saveSession`, `getSession`, `deleteSession`, `endSession`, `updateSessionJob` |
| `skanyr` | `listSites`, `siteFromCrawl`, `getSite`, `updateSite`, `deleteSite`, `sync`, `exportSite`, `getSiteApis`, `getSiteResources`, `searchSite`, `getFindings`, `getTechnologies`, `getTechnologyEvidence`, `listSnapshots`, `getTimeline`, `getTimelineSnapshot`, `diff`, `getGraph`, `getGraphStats`, `getSubgraph`, `listResources`, `getResource`, `search`, `extract`, `getExtractionText`, `getExtractionStructure` |
| `nexus` | `analyze`, `synthesize`, `verify`, `reason` |
| `parlyr` | `parse`, `chat`, `chatStream`, `deleteSession` |
| `fetchyr` | `storeCredentials`, `listCredentials`, `deleteCredentials`, `authenticate`, `startLoginSession`, `getSession`, `resumeSession`, `listSessions`, `invalidateSession`, `terminateSession`, `createWorkflow`, `listWorkflows`, `getWorkflow`, `updateWorkflow`, `deleteWorkflow`, `getWorkflowStatistics`, `executeWorkflow`, `getExecution`, `resumeExecution`, `createMultiSiteWorkflow`, `detectForms`, `fillForm`, `detectMfa`, `submitMfa`, `listMfaChallenges`, `getMfaChallenge`, `getMfaStatistics`, `checkDuplicate`, `createDedupSession`, `listDedupSessions`, `getDedupSession`, `getDedupSessionStatistics`, `getDedupDomainStatistics`, `discoverAuthChain`, `getAuthChainStatus`, `resumeAuthChainCredentials`, `resumeAuthChainMfa` |
| `kolektr` | `page`, `pageAll`, `extractHtml`, `getApiData`, `getApiDataPaginated`, `extractAllApiData`, `listContent`, `getContent`, `deleteContent`, `listJobs`, `getJob`, `getJobStatus`, `listScrapers`, `createScraper`, `getScraper`, `updateScraper`, `deleteScraper` |
| client | `crawl`, `crawlStream`, `getHandoff`, `waitForHandoff`, `createBatchJob`, `getBatchJob`, `listBatchJobs`, `getBatchJobResults`, `pauseBatchJob`, `resumeBatchJob`, `cancelBatchJob`, `exportBatchJob`, `downloadBatchJob`, `unifiedScrape`, `getUnifiedScrape` |

`ROUTES.md` lists the API route behind each call.

## Browser sessions and KloakdPage

A browser session is a real browser on Kloakd's crawlers, through a residential exit, that you drive one step at a time. `client.browser.page()` opens one and gives it the common calls of a Playwright `Page`, so moving a script off its own Playwright is mostly an import change:

```ts
const page = await client.browser.page('https://example.com', { country: 'US' });
await page.fill('input[name=q]', 'oolong'); // Playwright selectors: CSS, text=, xpath=, role=
await page.click('text=Search');
await page.press('input[name=q]', 'Enter');
await page.selectOption('select#size', 'Large');
console.log(await page.title(), page.url());
const png = await page.screenshot();        // Uint8Array
console.log(await page.text());             // the page as Markdown
await page.close();
```

Each call is one Kloakd step: Kloakd's own browser does the work, so the page sees none of the commands bot checks detect in a client's own DevTools (CDP) connection. A step that pays or deletes throws `ApprovalRequiredError` until a person approves it in the dashboard (Browser sessions); send it again with `client.browser.step(page.sessionId, 'click', { selector, approval_id: err.approvalId })`. A step that cannot be done throws `BrowserStepError`.

`client.browser.open()`, `get()`, `step()` and `close()` are the raw routes; `open(url, { cdp: true })` also gives a `connect_url` for your own Playwright, Puppeteer, Stagehand or Browser Use client, and `cdp_protected: true` holds back the commands bot checks detect.

## Errors

Every error extends `KloakdError` (`statusCode`, `message`, `code`: the API's error code).

| Error | When |
|---|---|
| `AuthenticationError` | 401: invalid or expired API key. |
| `PaymentRequiredError` | 402 `payment_required`: the last payment failed. |
| `NotEntitledError` | 403 `not_entitled` (`module`) or `tier_access_denied` (`feature`, `currentTier`, `requiredTier`); `upgradeUrl`. |
| `ForbiddenError` | Any other 403. `NotEntitledError` extends it. |
| `ConcurrencyLimitError` | 409 `concurrent_limit`: every work slot is in use (`tier`, `concurrentLimit`, `activeCrawls`, `activeRequests`). Not retried. |
| `CostAcknowledgementRequiredError` | 409 `cost_acknowledgement_required`: the estimate needs consent; start again with `estimateId` and `costAcknowledged: true`. Dashboard sessions only; API keys are not refused. |
| `RateLimitError` | 429 `rate_limited` (`retryAfter`, `resetAt`). `quotaExhausted` is true for the playground quota (`quotaUsed`, `quotaLimit`, `upgradeUrl`). |
| `QuotaExceededError` | 429 `gb_exhausted`: the plan's GB are used up (`tier`, `upgradeUrl`). |
| `RobotsDisallowedError` | 409 `ROBOTS_DISALLOWED`: the site's robots.txt stopped the call (`reason`, `host`, `rule`, `url`, `redirectedFrom`, `termsVersion`). Call again with `robotsAcknowledgedHosts: [err.host]` to go past it; see robots.txt above. Not retried. |
| `BillingUnavailableError` | 503 `billing_unavailable`: usage could not be checked; nothing was started. |
| `CrawlerTaskNotRunError` | 503 `crawler_task_not_run`: `fetchyr.authenticate`, `detectForms` or `fillForm` did not run to its end on a crawler (`reason`: `no_crawler_free`, `episode_overran`, `episode_task_failed` or `not_run`; `message` is the API's text). Extends `ApiError`. Not retried. |
| `RobotsCheckUnavailableError` | 503 `ROBOTS_CHECK_UNAVAILABLE`: KLOAKD could not read the site's robots.txt (`host`, `reason`, `retryAfter`); nothing was fetched and there is nothing to acknowledge. |
| `RobotsExitsRefusedError` | 503 `ROBOTS_CHECK_UNAVAILABLE` with `reason` `exits_refused`: every exit refused to connect to the site. Extends `RobotsCheckUnavailableError`. Not retried. |
| `UpstreamError` | 502. |
| `ApiError` | Any other error status. A 422 carries the API's validation messages. `code` holds the API's error code, for example 409 `invalid_batch_transition` and 503 `dispatch_failed` on the batch calls. |
| `JobFailedError` | A handed-off job failed or expired (`jobId`). |
| `JobTimeoutError` | A job was still running when the wait ran out (`jobId`). |
| `PollUrlRefusedError` | A 202's `poll_url` is not on the base URL's origin (`pollUrl`, `allowedOrigin`). The poll carries your API key, so it is not followed and nothing is sent there. |

### Retries

- 429 `rate_limited`: retried on any method after `Retry-After` (or the body's
  `retry_after`, or until `reset_at`); the playground quota is not retried.
- 503 `billing_unavailable` and `ROBOTS_CHECK_UNAVAILABLE`: retried on any
  method after `Retry-After` (nothing was started). Not `exits_refused`.
- 409 `ROBOTS_DISALLOWED` is never retried, and never acknowledged for you.
- Other 5xx and network errors: retried for GET, HEAD and DELETE only, with
  exponential backoff (1 s, 2 s, 4 s, … at most 60 s). POST, PUT and PATCH
  are not retried, since the API may already have done the work.
- Nothing else is retried, including 409 `concurrent_limit`.

### Work slots (concurrency)

Every metered call holds one of your organisation's work slots while it runs;
crawls and batches hold one until they finish. Slots per plan: Free 2,
Starter 5, Pro 10, Pro+ 20, Developer 50, Enterprise 100. A call over the
limit is refused with 409 `concurrent_limit` and nothing is started:

```typescript
import { ConcurrencyLimitError } from 'kloakd-sdk';

try {
  await client.kolektr.page(url, { schema });
} catch (err) {
  if (err instanceof ConcurrencyLimitError) {
    // e.g. tier 'free', 2 slots: 1 crawl or batch running, 1 other request in flight
    console.log(err.tier, err.concurrentLimit, err.activeCrawls, err.activeRequests);
  }
}
```

## License

MIT
