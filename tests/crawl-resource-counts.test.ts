/**
 * A crawl's resource counts (GAP-SDK-31), against kobe-scraper main
 * 3ea9db55: `CrawlStatusResponse.resource_bytes` and `blocked_requests`
 * (modules/webgrph/router.py:197-198) and the same two on each page node's
 * `metadata` (`NodeMetadata`, :112-113, filled at :1426-1427): maps of
 * request category to number, null when not reported.
 */
import { makeClient, mockFetch, mockFetchSequence } from './helpers.js';

// `outside_pages`: the crawl's requests outside its pages, on the status only
// (kobe-scraper a91d6788 `modules/webgrph/module.py:1275`, GAP-R1W-425).
const RESOURCE_BYTES = { document: 52340, script: 310200, data: 4100, outside_pages: 34909 };
const BLOCKED = { images: 41, fonts: 6, tracking: 12 };
const STATUS = {
  crawl_id: 'c1', status: 'completed', organization_id: 'o', total_pages: 1, max_depth_reached: 0,
  artifact_id: null, error: null, graph_data: null,
  resource_bytes: RESOURCE_BYTES, blocked_requests: BLOCKED,
};
const NODE = {
  id: '1', url: 'https://s/', parent_url: null, children_urls: [], depth: 0, category: 'page', classification_confidence: 0,
  metadata: {
    title: 'Home', fetch_status: 'fetched',
    resource_bytes: { document: 52340, script: 310200 }, blocked_requests: { images: 41 },
  },
};
const PAGES = { crawl_id: 'c1', nodes: [NODE], next_cursor: null, total: 1 };

describe('crawl resource counts', () => {
  it('the crawl result and its pages carry resourceBytes and blockedRequests', async () => {
    const f = mockFetchSequence([{ body: STATUS }, { body: PAGES }]);
    const r = await makeClient(f).webgrph.waitForCrawl('c1', { pollIntervalMs: 1 });
    expect(r.resourceBytes).toEqual(RESOURCE_BYTES);
    expect(r.blockedRequests).toEqual(BLOCKED);
    expect(r.pages[0]!.resourceBytes).toEqual({ document: 52340, script: 310200 });
    expect(r.pages[0]!.blockedRequests).toEqual({ images: 41 });
  });

  it('counts not reported are null', async () => {
    const { resource_bytes: _rb, blocked_requests: _br, ...bare } = STATUS;
    void _rb; void _br;
    const f = mockFetchSequence([
      { body: { ...bare, resource_bytes: null } },
      { body: { ...PAGES, nodes: [{ ...NODE, metadata: { title: 'Home' } }] } },
    ]);
    const r = await makeClient(f).webgrph.waitForCrawl('c1', { pollIntervalMs: 1 });
    expect([r.resourceBytes, r.blockedRequests]).toEqual([null, null]);
    expect([r.pages[0]!.resourceBytes, r.pages[0]!.blockedRequests]).toEqual([null, null]);
  });

  it('getCrawlPages reads them on each node', async () => {
    const { nodes } = await makeClient(mockFetch(PAGES)).webgrph.getCrawlPages('c1');
    expect(nodes[0]!.resourceBytes).toEqual({ document: 52340, script: 310200 });
  });
});
