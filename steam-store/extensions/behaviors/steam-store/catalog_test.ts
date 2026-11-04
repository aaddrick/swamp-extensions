import { assert, assertEquals, assertRejects, assertStringIncludes, assertThrows } from "@std/assert";
import { ZodError } from "npm:zod@4";
import { type Call, clone, fixture, fixtureResponse, stubFetch, testContext } from "../../../fixtures/helpers.ts";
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
  assertThrows(
    () => behavior.methods.query.arguments.parse({ ...validQuery, typefilters: {} }),
    ZodError,
    "typefilters",
  );
  assertThrows(() => behavior.methods.scan.arguments.parse({ ...validScan, typefilters: {} }), ZodError, "typefilters");
  assertThrows(() => behavior.methods.scan.arguments.parse({ ...validScan, max_pages: 1 }), ZodError, "max_pages");
  // Nested: a misspelt type_filters flag would otherwise mean "no filter".
  assertThrows(
    () => behavior.methods.query.arguments.parse({ ...validQuery, typeFilters: { include_game: true } }),
    ZodError,
    "include_game",
  );
  assertThrows(
    () => behavior.methods.scan.arguments.parse({ ...validScan, typeFilters: { include_game: true } }),
    ZodError,
    "include_game",
  );
  assertThrows(
    () => behavior.methods.query.arguments.parse({ ...validQuery, dataRequest: { include_review: true } }),
    ZodError,
    "include_review",
  );
  assertEquals(
    behavior.methods.query.arguments.parse({ ...validQuery, typeFilters: { include_games: true } }).typeFilters,
    { include_games: true },
  );
});

Deno.test("count: 1000 is accepted, 1001 is rejected by the schema (not clamped)", () => {
  assertEquals(behavior.methods.query.arguments.parse({ ...validQuery, count: 1000 }).count, 1000);
  assertEquals(behavior.methods.scan.arguments.parse({ count: 1000 }).count, 1000);
  assertThrows(() => behavior.methods.query.arguments.parse({ ...validQuery, count: 1001 }), ZodError);
  assertThrows(() => behavior.methods.scan.arguments.parse({ count: 1001 }), ZodError);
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
  // Every request carries the stable sort and the default data_request.
  for (const c of calls) {
    assertEquals((c.inputJson!.query as Record<string, unknown>).sort, 2);
    assertEquals(c.inputJson!.data_request, SCAN_DEFAULT_DATA_REQUEST);
  }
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

Deno.test("scan: a successful item without an appid is dropped as noAppid", async () => {
  const list = items(2);
  delete (list[1] as Record<string, unknown>).appid;
  const { http } = stubFetch({ "/IStoreQueryService/Query/v1/": catalogServer(list) });
  const t = testContext({ globalArgs: G });
  await behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx);
  const [page] = t.getWrittenResources().filter((w) => w.specName === "page");
  assertEquals((page.data.store_items as Item[]).map((i) => i.appid), [100]);
  assertEquals(page.data.dropped, { duplicate: 0, unsuccessful: 0, comingSoon: 0, noAppid: 1 });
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
  await assertRejects(() => behavior.methods.scan.execute({ ...scanDefaults, _http: http }, t.ctx));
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
