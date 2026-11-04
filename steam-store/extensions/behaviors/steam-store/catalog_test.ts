import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import {
  assertRejectsZod,
  assertZodError,
  type Call,
  clone,
  fixture,
  fixtureResponse,
  json,
  stubFetch,
  testContext,
} from "../../../fixtures/helpers.ts";
import { SteamHttpError } from "../../lib/steam.ts";
import { SCAN_DEFAULT_DATA_REQUEST } from "../../lib/args.ts";
import { behavior, buildQueryInput, pageInstance, SCAN_META } from "./catalog.ts";

const G = { language: "english", countryCode: "US", baseUrl: "https://api.example.test" };
type Item = Record<string, unknown> & { appid: number };
const REAL = fixtureResponse<{ metadata: Record<string, number>; store_items: Item[] }>("query.json");

const scanDefaults = {
  count: 2,
  sort: 2 as number | null,
  releasedOnly: true,
  typeFilters: { include_games: true },
  dataRequest: SCAN_DEFAULT_DATA_REQUEST,
  delay: 0.5,
  fromPage: 0,
  dropComingSoon: true,
};

/** A fake catalog: `items` served `count` at a time, honouring `start`. */
function catalogServer(items: Item[], total = items.length) {
  return (call: Call) => {
    const q = call.inputJson!.query as { start: number; count: number };
    const slice = items.slice(q.start, q.start + q.count);
    const page: Record<string, unknown> = {
      metadata: { total_matching_records: total, start: q.start, count: slice.length },
    };
    if (slice.length > 0) {
      page.ids = slice.map((i) => ({ appid: i.appid }));
      page.store_items = slice;
    }
    return { response: page };
  };
}

function items(n: number): Item[] {
  return Array.from({ length: n }, (_, i) => ({ ...clone(REAL.store_items[i % 5]), appid: 100 + i, id: 100 + i }));
}

Deno.test("buildQueryInput sends filters only when set and omits sort when null", () => {
  const input = buildQueryInput({
    start: 0,
    count: 5,
    sort: null,
    releasedOnly: false,
    language: "french",
    countryCode: "FR",
  });
  assertEquals(input, { query: { start: 0, count: 5 }, context: { language: "french", country_code: "FR" } });
  const full = buildQueryInput({
    start: 10,
    count: 5,
    sort: 2,
    typeFilters: { include_games: true },
    releasedOnly: true,
    dataRequest: { include_reviews: true },
    language: "english",
    countryCode: "US",
  });
  assertEquals(full, {
    query: { start: 10, count: 5, sort: 2, filters: { type_filters: { include_games: true }, released_only: true } },
    context: { language: "english", country_code: "US" },
    data_request: { include_reviews: true },
  });
});

Deno.test("query: real captured page is parsed and stored as returned", async () => {
  const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: REAL }) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.query.execute(
    { start: 0, count: 5, sort: 2, releasedOnly: true, dataRequest: { include_reviews: true }, _http: http },
    t.ctx,
  );
  const [w] = t.getWrittenResources();
  assertEquals([w.specName, w.name], ["query", "query-0"]);
  assertEquals(w.data, REAL);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url.origin, G.baseUrl);
  assertEquals(calls[0].inputJson, {
    query: { start: 0, count: 5, sort: 2, filters: { released_only: true } },
    context: { language: "english", country_code: "US" },
    data_request: { include_reviews: true },
  });
});

Deno.test("query and scan: non-default language and country are sent, not hard-coded", async () => {
  const FR = { ...G, language: "french", countryCode: "FR" };
  const q = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: REAL }) });
  const t = testContext({ globalArgs: FR });
  await behavior.methods.query.execute({ start: 0, count: 5, sort: 2, releasedOnly: false, _http: q.http }, t.ctx);
  assertEquals(q.calls[0].inputJson!.context, { language: "french", country_code: "FR" });

  const s = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(2)) });
  const t2 = testContext({ globalArgs: FR });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: s.http }, t2.ctx);
  assertEquals(s.calls.map((c) => c.inputJson!.context), [{ language: "french", country_code: "FR" }]);
  const meta = t2.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  const params = meta.params as Record<string, unknown>;
  assertEquals([params.language, params.countryCode], ["french", "FR"]);
});

const validQuery = { start: 0, count: 5, sort: 2, releasedOnly: false };
const validScan = { count: 5 };

Deno.test("query and scan arguments reject unknown keys (strict), at method and nested level", () => {
  // Sanity: the valid forms parse.
  behavior.methods.query.arguments.parse(validQuery);
  behavior.methods.scan.arguments.parse(validScan);
  // A misspelt method-level key is rejected, not stripped.
  const unknown = (path: string[], key: string) => ({ code: "unrecognized_keys", path, keys: [key] });
  assertZodError(
    () => behavior.methods.query.arguments.parse({ ...validQuery, typefilters: {} }),
    unknown([], "typefilters"),
  );
  assertZodError(
    () => behavior.methods.scan.arguments.parse({ ...validScan, typefilters: {} }),
    unknown([], "typefilters"),
  );
  assertZodError(() => behavior.methods.scan.arguments.parse({ ...validScan, max_pages: 1 }), unknown([], "max_pages"));
  // Nested: a misspelt type_filters flag would otherwise mean "no filter".
  assertZodError(
    () => behavior.methods.query.arguments.parse({ ...validQuery, typeFilters: { include_game: true } }),
    unknown(["typeFilters"], "include_game"),
  );
  assertZodError(
    () => behavior.methods.scan.arguments.parse({ ...validScan, typeFilters: { include_game: true } }),
    unknown(["typeFilters"], "include_game"),
  );
  assertZodError(
    () => behavior.methods.query.arguments.parse({ ...validQuery, dataRequest: { include_review: true } }),
    unknown(["dataRequest"], "include_review"),
  );
  assertEquals(
    behavior.methods.query.arguments.parse({ ...validQuery, typeFilters: { include_games: true } }).typeFilters,
    { include_games: true },
  );
});

Deno.test("count: 1000 is accepted, 1001 is rejected by the schema (not clamped)", () => {
  assertEquals(behavior.methods.query.arguments.parse({ ...validQuery, count: 1000 }).count, 1000);
  assertEquals(behavior.methods.scan.arguments.parse({ count: 1000 }).count, 1000);
  assertZodError(() => behavior.methods.query.arguments.parse({ ...validQuery, count: 1001 }), {
    code: "too_big",
    path: ["count"],
  });
  assertZodError(() => behavior.methods.scan.arguments.parse({ count: 1001 }), { code: "too_big", path: ["count"] });
});

Deno.test("scan: pages until the reported total, dedupes, drops failures and coming-soon, marks complete", async () => {
  const list = items(5);
  list[3] = { ...clone(list[1]) }; // duplicate appid across pages
  list[4] = { ...list[4], success: 15 };
  list.push({ ...items(7)[6], is_coming_soon: true });
  const { http, calls, sleeps } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx);

  const pages = t.getWrittenResources().filter((w) => w.specName === "page");
  assertEquals(pages.map((p) => p.name), ["page-0000", "page-0001", "page-0002"]);
  const kept = pages.flatMap((p) => (p.data.store_items as Item[]).map((i) => i.appid));
  assertEquals(kept, [100, 101, 102]);
  assertEquals(pages[1].data.dropped, { duplicate: 1, unsuccessful: 0, comingSoon: 0, noAppid: 0 });
  assertEquals(pages[2].data.dropped, { duplicate: 0, unsuccessful: 1, comingSoon: 1, noAppid: 0 });
  assertEquals(calls.length, 3);
  assertEquals(sleeps, [500, 500]);
  const metas = t.getWrittenResources().filter((w) => w.name === SCAN_META);
  const last = metas.at(-1)!.data;
  assertEquals([last.complete, last.pages, last.uniqueItems, last.totalMatchingRecords], [true, 3, 3, 6]);
  // Every request carries the paging offset, the sort, both filters, the
  // passed data_request and the context, and goes to the overridden baseUrl.
  assertEquals(
    calls.map((c) => c.inputJson),
    [0, 2, 4].map((start) => ({
      query: {
        start,
        count: 2,
        sort: 2,
        filters: { type_filters: { include_games: true }, released_only: true },
      },
      context: { language: "english", country_code: "US" },
      data_request: SCAN_DEFAULT_DATA_REQUEST,
    })),
  );
  assertEquals(calls.map((c) => c.url.origin), [G.baseUrl, G.baseUrl, G.baseUrl]);
  const log = t.getWrittenFiles().find((f) => f.specName === "scanLog")!;
  assertStringIncludes(log.text!, "complete: 3 pages, 3 unique items");
  // Stored items are the parsed payload: 64-bit cents stay strings, omitted
  // protobuf defaults stay omitted (no injected `is_free: false`).
  const stored = (pages[0].data.store_items as Item[])[0];
  const price = (stored.best_purchase_option as Record<string, unknown>).final_price_in_cents;
  assertEquals(price, (REAL.store_items[0].best_purchase_option as Record<string, unknown>).final_price_in_cents);
  assertEquals(typeof price, "string");
  assert(!("is_free" in stored), "an omitted default must not be filled in");
  assert(!("is_coming_soon" in stored), "an omitted default must not be filled in");
});

Deno.test("scan: successful items without an appid or with appid 0 are dropped as noAppid", async () => {
  const list = items(4);
  delete (list[1] as Record<string, unknown>).appid;
  list[2] = { ...list[2], appid: 0 }; // success 1 but appid 0
  // The captured GetItems "no such app" stub (success 15, appid 0) is unsuccessful, not noAppid.
  list[3] = clone(fixtureResponse<{ store_items: Item[] }>("items.json").store_items[5]);
  assertEquals([list[3].success, list[3].appid], [15, 0]);
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, count: 4, _http: http }, t.ctx);
  const [page] = t.getWrittenResources().filter((w) => w.specName === "page");
  assertEquals((page.data.store_items as Item[]).map((i) => i.appid), [100]);
  assertEquals(page.data.dropped, { duplicate: 0, unsuccessful: 1, comingSoon: 0, noAppid: 2 });
});

Deno.test("scan: dropComingSoon false keeps coming-soon items", async () => {
  const list = items(2).map((i) => ({ ...i, is_coming_soon: true }));
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, dropComingSoon: false, _http: http }, t.ctx);
  const [page] = t.getWrittenResources().filter((w) => w.specName === "page");
  assertEquals((page.data.store_items as Item[]).map((i) => [i.appid, i.is_coming_soon]), [[100, true], [101, true]]);
  assertEquals(page.data.dropped, { duplicate: 0, unsuccessful: 0, comingSoon: 0, noAppid: 0 });
});

Deno.test("scan: an item with review_score above 9 fails validation and nothing is written", async () => {
  const list = items(2);
  list[1].reviews = { summary_filtered: { review_count: 10, percent_positive: 100, review_score: 10 } };
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await assertRejectsZod(() => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx), {
    code: "too_big",
    path: ["store_items", 1, "reviews", "summary_filtered", "review_score"],
  });
  assertEquals(t.getWrittenResources().filter((w) => w.specName === "page"), []);
  // Score 9 is the top of the scale and passes.
  list[1].reviews = { summary_filtered: { review_count: 10, percent_positive: 100, review_score: 9 } };
  const ok = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t2 = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: ok.http }, t2.ctx);
  assertEquals(t2.getWrittenResources().filter((w) => w.specName === "page").length, 1);
});

Deno.test("scan: the captured empty end-of-results page ends the scan without writing a page", async () => {
  const END = fixture<{ response: Record<string, unknown> }>("query_end.json").response;
  const { http, calls, sleeps } = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: END }) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx);
  assertEquals(calls.length, 1);
  assertEquals(sleeps, []);
  assertEquals(t.getWrittenResources().filter((w) => w.specName === "page"), []);
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.complete, meta.pages, meta.uniqueItems, meta.highWater], [true, 0, 0, 0]);
  const log = t.getWrittenFiles().find((f) => f.specName === "scanLog")!;
  assertStringIncludes(log.text!, "empty page: end of results");
  assertStringIncludes(log.text!, "complete: 0 pages, 0 unique items");
});

Deno.test("scan: maxPages leaves the scan incomplete", async () => {
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(6)) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, maxPages: 2, _http: http }, t.ctx);
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.complete, meta.pages], [false, 2]);
});

Deno.test("scan: a page that fails validation is not written; earlier pages and progress survive", async () => {
  const good = catalogServer(items(6));
  const { http } = stubFetch({
    "/IStoreQueryService/Query/v1/": [good, () => ({ response: { metadata: { total_matching_records: "six" } } })],
  });
  const t = testContext({ globalArgs: G });
  await assertRejectsZod(() => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx), {
    code: "invalid_type",
    path: ["metadata", "total_matching_records"],
  });
  assertEquals(t.getWrittenResources().filter((w) => w.specName === "page").map((w) => w.name), ["page-0000"]);
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.complete, meta.pages], [false, 1]);
  // The log is still finalised on the error path.
  assertEquals(t.getWrittenFiles().filter((f) => f.specName === "scanLog").length, 1);
});

Deno.test("scan: a completed shorter scan deletes stale pages from an earlier, longer scan", async () => {
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(4)) });
  const prevMeta = {
    paramsHash: "old",
    params: {},
    startedAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    totalMatchingRecords: 10,
    pages: 5,
    highWater: 5,
    uniqueItems: 10,
    complete: true,
  };
  const t = testContext({ globalArgs: G, storedResources: { [SCAN_META]: prevMeta } });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx);
  assertEquals(t.getDeletedResources(), [pageInstance(2), pageInstance(3), pageInstance(4)]);
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.highWater, meta.pages], [2, 2]);
});

Deno.test("scan: resume requires matching parameters and seeds dedupe from stored pages", async () => {
  const list = items(4);
  const first = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, maxPages: 1, _http: first.http }, t.ctx);

  // Different parameters: refused.
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, count: 3, fromPage: 1, _http: first.http }, t.ctx),
    Error,
    "parameters differ",
  );

  // Same parameters: continues at page 1; an appid already on page 0 is a duplicate.
  list[2] = clone(list[0]);
  const second = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  await behavior.methods.scan.execute({ ...scanDefaults, fromPage: 1, _http: second.http }, t.ctx);
  assertEquals((second.calls[0].inputJson!.query as Record<string, number>).start, 2);
  const page1 = t.getWrittenResources().filter((w) => w.name === "page-0001").at(-1)!;
  assertEquals((page1.data.dropped as Record<string, number>).duplicate, 1);
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.complete, meta.pages, meta.uniqueItems], [true, 2, 3]);
});

Deno.test("scan: resume without a previous scan is refused before any request", async () => {
  const { http, calls } = stubFetch({});
  const t = testContext({ globalArgs: G });
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, fromPage: 3, _http: http }, t.ctx),
    Error,
    "no previous scan-meta",
  );
  assertEquals([calls.length, t.getWrittenResources().length], [0, 0]);
});

Deno.test("query: a malformed response is a ZodError and nothing is written", async () => {
  const { http } = stubFetch({
    "/IStoreQueryService/Query/v1/": () => ({ response: { metadata: { total_matching_records: "six" } } }),
  });
  const t = testContext({ globalArgs: G });
  await assertRejectsZod(() => behavior.methods.query.execute({ ...validQuery, _http: http }, t.ctx), {
    code: "invalid_type",
    path: ["metadata", "total_matching_records"],
  });
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("query: the instance name and request carry the start offset", async () => {
  const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: REAL }) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.query.execute({ ...validQuery, start: 10, _http: http }, t.ctx);
  assertEquals(t.getWrittenResources().map((w) => [w.specName, w.name]), [["query", "query-10"]]);
  assertEquals(calls[0].inputJson!.query, { start: 10, count: 5, sort: 2 });
});

Deno.test("scan arguments default to the stable sort, the scan data_request and dropping coming-soon", () => {
  assertEquals(behavior.methods.scan.arguments.parse({}), {
    count: 1000,
    sort: 2,
    releasedOnly: false,
    dataRequest: SCAN_DEFAULT_DATA_REQUEST,
    delay: 0.5,
    fromPage: 0,
    dropComingSoon: true,
  });
});

/** Run a scan that stops after `maxPages`, returning its stored marker and pages. */
async function partialScan(list: Item[], maxPages: number) {
  const s = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, maxPages, _http: s.http }, t.ctx);
  const stored: Record<string, Record<string, unknown>> = {};
  for (const w of t.getWrittenResources()) {
    if (w.specName === "page" || w.name === SCAN_META) stored[w.name] = w.data;
  }
  assertEquals(stored[SCAN_META].complete, false);
  return stored;
}

Deno.test("scan: resume past the previous scan's last page is refused before any request", async () => {
  const stored = await partialScan(items(8), 1);
  const { http, calls } = stubFetch({});
  const t = testContext({ globalArgs: G, storedResources: stored });
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, fromPage: 2, _http: http }, t.ctx),
    Error,
    "previous scan only reached page 1",
  );
  assertEquals([calls.length, t.getWrittenResources().length, t.getDeletedResources().length], [0, 0, 0]);
});

Deno.test("scan: resume with an earlier page missing is refused before any request", async () => {
  const stored = await partialScan(items(8), 2);
  delete stored[pageInstance(1)];
  const { http, calls } = stubFetch({});
  const t = testContext({ globalArgs: G, storedResources: stored });
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, fromPage: 2, _http: http }, t.ctx),
    Error,
    "page-0001 is missing",
  );
  assertEquals([calls.length, t.getWrittenResources().length, t.getDeletedResources().length], [0, 0, 0]);
});

Deno.test("scan: resume with different typeFilters or dropComingSoon is refused (params hash)", async () => {
  const stored = await partialScan(items(8), 1);
  for (const change of [{ typeFilters: { include_dlc: true } }, { dropComingSoon: false }]) {
    const { http, calls } = stubFetch({});
    const t = testContext({ globalArgs: G, storedResources: stored });
    await assertRejects(
      () => behavior.methods.scan.execute({ ...scanDefaults, ...change, fromPage: 1, _http: http }, t.ctx),
      Error,
      "parameters differ",
    );
    assertEquals([calls.length, t.getWrittenResources().length], [0, 0]);
  }
});

Deno.test("scan: resume keeps the original startedAt", async () => {
  const list = items(4);
  const stored = await partialScan(list, 1);
  const startedAt = "2026-10-01T00:00:00.000Z";
  stored[SCAN_META] = { ...stored[SCAN_META], startedAt };
  const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G, storedResources: stored });
  await behavior.methods.scan.execute({ ...scanDefaults, fromPage: 1, _http: http }, t.ctx);
  assertEquals(calls.map((c) => c.url.origin), [G.baseUrl]);
  const metas = t.getWrittenResources().filter((w) => w.name === SCAN_META).map((w) => w.data);
  assertEquals(metas.map((m) => m.startedAt), metas.map(() => startedAt));
  assertEquals([metas.at(-1)!.complete, metas.at(-1)!.pages], [true, 2]);
});

class Cancelled extends Error {}

Deno.test("scan: cancelling during the between-page delay stops the scan without another request", async () => {
  const s = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(4)) });
  const t = testContext({ globalArgs: G });
  const controller = new AbortController();
  t.ctx.signal = controller.signal;
  // No `sleep` seam: the real 10 s delay is under test. Cancellation arrives
  // 20 ms into it. A delay that ignored the signal would still fail (the next
  // request sees the aborted signal), but only after the full 10 s, so the
  // elapsed-time bound is what separates honouring cancellation from not.
  const http = { fetch: s.http.fetch, signal: s.http.signal };
  const cancelled = new Cancelled("cancelled");
  const timer = setTimeout(() => controller.abort(cancelled), 20);
  const t0 = performance.now();
  try {
    await assertRejects(
      () => behavior.methods.scan.execute({ ...scanDefaults, delay: 10, _http: http }, t.ctx),
      Cancelled,
      "cancelled",
    );
  } finally {
    clearTimeout(timer);
  }
  const elapsed = performance.now() - t0;
  assert(elapsed < 5000, `scan took ${Math.round(elapsed)} ms to stop; the delay ignored cancellation`);
  assertEquals(s.calls.length, 1);
  assertEquals(t.getWrittenResources().filter((w) => w.specName === "page").map((w) => w.name), ["page-0000"]);
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.complete, meta.pages], [false, 1]);
});

/** A finished 2-page scan of `list` (count 2): its stored marker (complete) and pages. */
async function completeScan(list: Item[]) {
  const s = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: s.http }, t.ctx);
  const stored: Record<string, Record<string, unknown>> = {};
  for (const w of t.getWrittenResources()) {
    if (w.specName === "page" || w.name === SCAN_META) stored[w.name] = w.data;
  }
  assertEquals([stored[SCAN_META].complete, stored[SCAN_META].pages], [true, 2]);
  return stored;
}

Deno.test("scan: a re-scan that fails on its first page leaves a complete marker unchanged", async () => {
  const stored = await completeScan(items(4));
  for (const fromPage of [0, 1]) {
    // A non-retryable 400 on the first page this run fetches.
    const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": () => json({}, 400) });
    const t = testContext({ globalArgs: G, storedResources: clone(stored) });
    await assertRejects(
      () => behavior.methods.scan.execute({ ...scanDefaults, fromPage, _http: http }, t.ctx),
      SteamHttpError,
    );
    assertEquals(calls.length, 1);
    // No marker write at all: the stored one (complete, 2 pages) is what `select` still sees.
    assertEquals(t.getWrittenResources(), [], `fromPage ${fromPage}`);
    assertEquals(t.getDeletedResources(), []);
  }
});

/**
 * Record marker writes and page deletes in one ordered list. The harness keeps the written object by
 * reference and the scan keeps updating its marker object, so each marker is snapshotted as written.
 * `failPageWrite` / `failDelete` make the first such call reject (after recording the attempt).
 */
function recordEvents(t: ReturnType<typeof testContext>, opts: { failPageWrite?: Error; failDelete?: Error } = {}) {
  const events: Array<
    { op: "write"; spec: string; name: string; data: Record<string, unknown> } | { op: "delete"; name: string }
  > = [];
  const write = t.ctx.writeResource.bind(t.ctx);
  const del = t.ctx.deleteResource.bind(t.ctx);
  let deletes = 0;
  // deno-lint-ignore no-explicit-any
  const ctx = t.ctx as any;
  ctx.writeResource = (spec: string, name: string, data: Record<string, unknown>) => {
    events.push({ op: "write", spec, name, data: clone(data) });
    if (spec === "page" && opts.failPageWrite) return Promise.reject(opts.failPageWrite);
    return write(spec, name, data);
  };
  ctx.deleteResource = (name: string) => {
    events.push({ op: "delete", name });
    if (opts.failDelete && deletes++ === 0) return Promise.reject(opts.failDelete);
    return del(name);
  };
  const metas = () =>
    events.flatMap((e) => (e.op === "write" && e.spec === "scanMeta" ? [e.data] : [] as Record<string, unknown>[]));
  return { events, metas };
}

Deno.test("scan: a re-scan whose first page is the end marks the scan incomplete before deleting stale pages", async () => {
  const stored = await completeScan(items(4));
  const END = fixture<{ response: Record<string, unknown> }>("query_end.json").response;
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: END }) });
  const t = testContext({ globalArgs: G, storedResources: stored });
  const { events, metas } = recordEvents(t);
  await behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx);
  assertEquals(t.getDeletedResources(), [pageInstance(0), pageInstance(1)]);
  assertEquals(metas().map((m) => [m.complete, m.pages, m.highWater]), [[false, 0, 2], [true, 0, 0]]);
  // Order is the point: the incomplete marker lands before the first delete, the complete one after the last.
  assertEquals(
    events.map((e) => e.op === "delete" ? `delete ${e.name}` : `${e.spec} complete=${e.data.complete}`),
    ["scanMeta complete=false", "delete page-0000", "delete page-0001", "scanMeta complete=true"],
  );
});

Deno.test("scan: a stale-page delete that fails leaves an incomplete marker with the old highWater", async () => {
  const stored = await completeScan(items(4));
  const END = fixture<{ response: Record<string, unknown> }>("query_end.json").response;
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: END }) });
  const t = testContext({ globalArgs: G, storedResources: stored });
  const boom = new Error("delete broke");
  const { events, metas } = recordEvents(t, { failDelete: boom });
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx),
    Error,
    "delete broke",
  );
  assertEquals(events.filter((e) => e.op === "delete").map((e) => e.name), [pageInstance(0)]);
  // The last marker written says incomplete and still covers both old pages (highWater 2), so a later
  // scan knows they may be there and `select` refuses the partial data.
  const last = metas().at(-1);
  assert(last, "no marker was written before the failing delete");
  assertEquals([last.complete, last.pages, last.highWater], [false, 0, 2]);
  assertEquals(t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data.complete, false);
});

Deno.test("scan: a re-scan whose first page write fails writes no marker over a complete one", async () => {
  const stored = await completeScan(items(4));
  const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(4)) });
  const t = testContext({ globalArgs: G, storedResources: clone(stored) });
  const { events } = recordEvents(t, { failPageWrite: new Error("page write broke") });
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx),
    Error,
    "page write broke",
  );
  assertEquals(calls.length, 1);
  // The page write was attempted, and nothing else: no scanMeta write, so the stored complete marker stands.
  assertEquals(events.map((e) => e.op === "write" ? [e.spec, e.name] : ["delete", e.name]), [["page", "page-0000"]]);
  assertEquals(t.getWrittenResources().filter((w) => w.specName === "scanMeta"), []);
  assertEquals(t.getDeletedResources(), []);
});

Deno.test("scan: returns the page handles, the log handle and the final marker handle", async () => {
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(4)) });
  const t = testContext({ globalArgs: G });
  const result = await behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx);
  const written = t.getWrittenResources();
  const pages = written.filter((w) => w.specName === "page").map((w) => w.handle);
  const log = t.getWrittenFiles().filter((f) => f.specName === "scanLog").map((f) => f.handle);
  const lastMeta = written.filter((w) => w.name === SCAN_META).at(-1)!.handle;
  assertEquals(pages.length, 2);
  assertEquals(log.length, 1);
  assertEquals(result.dataHandles, [...pages, ...log, lastMeta]);
});

/** Make the scan log's `finalize` throw; returns the context. */
function failingFinalize(t: ReturnType<typeof testContext>) {
  const create = t.ctx.createFileWriter.bind(t.ctx);
  // deno-lint-ignore no-explicit-any
  (t.ctx as any).createFileWriter = (spec: string, name: string) => {
    const w = create(spec, name);
    return { ...w, writeLine: w.writeLine.bind(w), finalize: () => Promise.reject(new Error("finalize broke")) };
  };
}

Deno.test("scan: a failing log finalize does not hide the error that stopped the scan", async () => {
  const { http } = stubFetch({
    "/IStoreQueryService/Query/v1/": () => ({ response: { metadata: { total_matching_records: "six" } } }),
  });
  const t = testContext({ globalArgs: G });
  failingFinalize(t);
  // The rejection must be the page's ZodError, not the finalize Error("finalize broke").
  await assertRejectsZod(() => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx), {
    code: "invalid_type",
    path: ["metadata", "total_matching_records"],
  });
  assertEquals(
    t.getLogsByLevel("warning").map((l) => [l.message, l.args]),
    [["Could not finalize the scan log after an error: {error}", [{ error: "finalize broke" }]]],
  );
});

Deno.test("scan: on success a failing log finalize is still an error", async () => {
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(2)) });
  const t = testContext({ globalArgs: G });
  failingFinalize(t);
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx),
    Error,
    "finalize broke",
  );
});

Deno.test("query: logs what it requests on entry, before the request", async () => {
  // A non-retryable 400: the entry log must already be there when the request fails.
  const failing = stubFetch({ "/IStoreQueryService/Query/v1/": () => json({}, 400) });
  const t1 = testContext({ globalArgs: G });
  await assertRejects(
    () =>
      behavior.methods.query.execute(
        { start: 40, count: 20, sort: null, releasedOnly: false, _http: failing.http },
        t1.ctx,
      ),
    SteamHttpError,
  );
  assertEquals(t1.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Querying the catalog at start {start} ({count}/page, sort {sort})", [{ start: 40, count: 20, sort: "none" }]],
  ]);

  // The captured page (total 136,149 matching, 5 returned): entry log, then the stored-page log.
  const ok = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: REAL }) });
  const t2 = testContext({ globalArgs: G });
  await behavior.methods.query.execute(
    { start: 0, count: 5, sort: 2, releasedOnly: true, dataRequest: { include_reviews: true }, _http: ok.http },
    t2.ctx,
  );
  assertEquals(t2.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Querying the catalog at start {start} ({count}/page, sort {sort})", [{ start: 0, count: 5, sort: 2 }]],
    ["Query start {start}: {count} of {total}", [{
      start: 0,
      count: REAL.metadata.count,
      total: REAL.metadata.total_matching_records,
    }]],
  ]);
});

Deno.test("scan: logs its final outcome when complete", async () => {
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(4)) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Scanning from page {fromPage} ({count}/page, sort {sort})", [{ fromPage: 0, count: 2, sort: 2 }]],
    ["Page {page} ({done}/{total}): {kept} kept, {dropped} dropped", [{
      page: 0,
      done: 2,
      total: 4,
      kept: 2,
      dropped: 0,
    }]],
    ["Page {page} ({done}/{total}): {kept} kept, {dropped} dropped", [{
      page: 1,
      done: 4,
      total: 4,
      kept: 2,
      dropped: 0,
    }]],
    ["Scan complete: {pages} pages, {uniqueItems} unique items", [{ pages: 2, uniqueItems: 4 }]],
  ]);
});

Deno.test("scan: logs where to resume when stopped by maxPages", async () => {
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(6)) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, maxPages: 1, _http: http }, t.ctx);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]).at(-1), [
    "Scan stopped after maxPages at page {page}; resume with fromPage={page}",
    [{ page: 1 }],
  ]);
  assertEquals(t.getLogsByLevel("info").length, 3); // entry, page 0, stopped
});

/** Make the scan log's `writeLine` throw on its first call. */
function failingWriteLine(t: ReturnType<typeof testContext>, err: Error) {
  const create = t.ctx.createFileWriter.bind(t.ctx);
  // deno-lint-ignore no-explicit-any
  (t.ctx as any).createFileWriter = (spec: string, name: string) => {
    const w = create(spec, name);
    let calls = 0;
    return {
      ...w,
      writeLine: (line: string) => (calls++ === 0 ? Promise.reject(err) : w.writeLine(line)),
      finalize: w.finalize.bind(w),
    };
  };
}

Deno.test("scan: a re-scan whose first log line fails has already replaced the complete marker", async () => {
  const stored = await completeScan(items(4));
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(4)) });
  const t = testContext({ globalArgs: G, storedResources: clone(stored) });
  const { events, metas } = recordEvents(t);
  failingWriteLine(t, new Error("writeLine broke"));
  // Different parameters (sort 1, not 2): page-0000 is now from a different scan than page-0001.
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, sort: 1, _http: http }, t.ctx),
    Error,
    "writeLine broke",
  );
  // The new page landed, and the marker for this run (incomplete, new params, old highWater) right after it,
  // so `select` no longer sees a "complete" marker over the mixed pages.
  assertEquals(
    events.map((e) => e.op === "write" ? `${e.spec} ${e.name}` : `delete ${e.name}`),
    ["page page-0000", `scanMeta ${SCAN_META}`],
  );
  const [m] = metas();
  assertEquals([m.complete, m.pages, m.highWater], [false, 1, 2]);
  assert(m.paramsHash !== stored[SCAN_META].paramsHash, "the marker must carry this run's parameters");
  assertEquals(t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data.complete, false);
});

Deno.test("scan: a resumed run stopped by maxPages logs the absolute resume page", async () => {
  // Pages 0 and 1 are stored; resuming at page 1 for one page stops before page 2.
  const stored = await partialScan(items(6), 2);
  const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(6)) });
  const t = testContext({ globalArgs: G, storedResources: stored });
  await behavior.methods.scan.execute({ ...scanDefaults, fromPage: 1, maxPages: 1, _http: http }, t.ctx);
  assertEquals(calls.map((c) => (c.inputJson!.query as Record<string, number>).start), [2]);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]).at(-1), [
    "Scan stopped after maxPages at page {page}; resume with fromPage={page}",
    [{ page: 2 }],
  ]);
  const log = t.getWrittenFiles().find((f) => f.specName === "scanLog")!;
  assertStringIncludes(log.text!, "stopped after maxPages at page 2; resume with fromPage=2");
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.complete, meta.pages], [false, 2]);
});

Deno.test("scan: a resumed scan that completes reports absolute pages and total unique items", async () => {
  // Page 0 (2 items) is stored; the resumed run fetches pages 1 and 2 (4 more items).
  const stored = await partialScan(items(6), 1);
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(6)) });
  const t = testContext({ globalArgs: G, storedResources: stored });
  await behavior.methods.scan.execute({ ...scanDefaults, fromPage: 1, _http: http }, t.ctx);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]).at(-1), [
    "Scan complete: {pages} pages, {uniqueItems} unique items",
    [{ pages: 3, uniqueItems: 6 }],
  ]);
  const log = t.getWrittenFiles().find((f) => f.specName === "scanLog")!;
  assertStringIncludes(log.text!, "complete: 3 pages, 6 unique items");
  const meta = t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  assertEquals([meta.complete, meta.pages, meta.uniqueItems], [true, 3, 6]);
});

Deno.test("scan: a re-scan whose only page fails its log line has already replaced the complete marker", async () => {
  // The previous complete scan has 2 pages. The re-scan (sort 1: a different paramsHash) gets one
  // non-empty page whose total fits in it, so that page is both the first and the last.
  const stored = await completeScan(items(4));
  const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(items(2)) });
  const t = testContext({ globalArgs: G, storedResources: clone(stored) });
  const { events, metas } = recordEvents(t);
  failingWriteLine(t, new Error("writeLine broke"));
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, sort: 1, _http: http }, t.ctx),
    Error,
    "writeLine broke",
  );
  assertEquals(calls.length, 1);
  assertEquals(
    events.map((e) => e.op === "write" ? `${e.spec} ${e.name}` : `delete ${e.name}`),
    ["page page-0000", `scanMeta ${SCAN_META}`],
  );
  const [m] = metas();
  assertEquals([m.complete, m.pages, m.highWater], [false, 1, 2]);
  assert(m.paramsHash !== stored[SCAN_META].paramsHash, "the marker must carry this run's parameters");
});

Deno.test("scan: the in-loop marker raises highWater to the pages stored by this run", async () => {
  // A fresh scan (old highWater 0) stores pages 0 and 1, then page 2 fails with a non-retryable 400.
  const good = catalogServer(items(6));
  const { http, calls } = stubFetch({ "/IStoreQueryService/Query/v1/": [good, good, () => json({}, 400)] });
  const t = testContext({ globalArgs: G });
  const { metas } = recordEvents(t);
  await assertRejects(() => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx), SteamHttpError);
  assertEquals(calls.length, 3);
  assertEquals(t.getWrittenResources().filter((w) => w.specName === "page").map((w) => w.name), [
    "page-0000",
    "page-0001",
  ]);
  assertEquals(metas().map((m) => [m.complete, m.pages, m.highWater]), [[false, 1, 1], [false, 2, 2]]);
});

Deno.test("scan: resuming one page below highWater into the end marks incomplete before its one delete", async () => {
  // Near-miss: exactly one stale page (page-0001) above the resume point.
  const stored = await completeScan(items(4));
  const END = fixture<{ response: Record<string, unknown> }>("query_end.json").response;
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: END }) });
  const t = testContext({ globalArgs: G, storedResources: stored });
  const { events, metas } = recordEvents(t, { failDelete: new Error("delete broke") });
  await assertRejects(
    () => behavior.methods.scan.execute({ ...scanDefaults, fromPage: 1, _http: http }, t.ctx),
    Error,
    "delete broke",
  );
  assertEquals(
    events.map((e) => e.op === "delete" ? `delete ${e.name}` : `${e.spec} complete=${e.data.complete}`),
    ["scanMeta complete=false", "delete page-0001"],
  );
  assertEquals(metas().map((m) => [m.complete, m.pages, m.highWater]), [[false, 1, 2]]);
});

Deno.test("scan: resuming at highWater into the end writes one complete marker and deletes nothing", async () => {
  const stored = await completeScan(items(4));
  const END = fixture<{ response: Record<string, unknown> }>("query_end.json").response;
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": () => ({ response: END }) });
  const t = testContext({ globalArgs: G, storedResources: stored });
  const { events, metas } = recordEvents(t);
  await behavior.methods.scan.execute({ ...scanDefaults, fromPage: 2, _http: http }, t.ctx);
  assertEquals(t.getDeletedResources(), []);
  assertEquals(events.filter((e) => e.op === "delete"), []);
  assertEquals(metas().map((m) => [m.complete, m.pages, m.highWater]), [[true, 2, 2]]);
});

Deno.test("scan: a resumed scan that completes below an older highWater deletes the stale pages", async () => {
  const t = testContext({ globalArgs: G });
  const run = async (list: Item[], extra: Record<string, unknown>) => {
    const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
    await behavior.methods.scan.execute({ ...scanDefaults, ...extra, _http: http }, t.ctx);
  };
  const lastMeta = () => t.getWrittenResources().filter((w) => w.name === SCAN_META).at(-1)!.data;
  // A complete 4-page scan, then a re-scan with the same parameters stopped after 1 page:
  // pages 1, highWater still 4 (pages 1-3 are the old scan's).
  await run(items(8), {});
  await run(items(8), { maxPages: 1 });
  assertEquals([lastMeta().complete, lastMeta().pages, lastMeta().highWater], [false, 1, 4]);
  assertEquals(t.getDeletedResources(), []);
  // The catalog shrank to 2 pages: the resumed run ends at page 2 and must drop pages 2 and 3.
  await run(items(4), { fromPage: 1 });
  assertEquals(t.getDeletedResources(), [pageInstance(2), pageInstance(3)]);
  assertEquals([lastMeta().complete, lastMeta().pages, lastMeta().highWater], [true, 2, 2]);
});
