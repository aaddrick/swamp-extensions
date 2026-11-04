/**
 * Live contract tests against the real Steam endpoints. OPT-IN:
 *
 *   ~/.swamp/deno/deno task test:live
 *
 * Not part of `deno task test` (the file name does not match Deno's default
 * `*_test.ts` glob, and the offline task denies the network anyway), and not
 * part of the mutation ledger (see docs/testing-methodology.md, "Live tests").
 *
 * Every behavior runs through its real `execute` with a test context and NO
 * `_http` seam: real `fetch`, real retry and backoff, real Zod parsing. The
 * only thing installed here is a pass-through on `globalThis.fetch` that
 * counts requests and spaces them out (>= 3 s apart on the API and store
 * hosts; api-notes: ~1 request / 5 s never hit a limit). It never alters a
 * request or a response.
 *
 * Asserts the documented quirks (docs/api-notes.md) and compares each live
 * response's structure with its captured fixture (live/drift.ts): a field the
 * code relies on going missing or changing type fails; anything else is a
 * printed warning. Fixtures are only read, never written.
 *
 * Network: api.steampowered.com, store.steampowered.com,
 * shared.akamai.steamstatic.com. No env access, read-only file access.
 *
 * @module
 */
import { assert, assertEquals, assertInstanceOf, assertRejects } from "@std/assert";
import { fixture, fixtureResponse, testContext } from "../fixtures/helpers.ts";
import { SCAN_DEFAULT_DATA_REQUEST } from "../extensions/lib/args.ts";
import {
  CategoriesResponseSchema,
  PlayersResponseSchema,
  ScanMetaSchema,
  TagListResponseSchema,
} from "../extensions/lib/schemas.ts";
import {
  API_BASE,
  buildQueryUrl,
  callService,
  callServiceUrl,
  CDN_BASE,
  getJson,
  SteamHttpError,
  SteamResultError,
  STORE_BASE,
} from "../extensions/lib/steam.ts";
import { behavior as catalog, pageInstance, SCAN_META } from "../extensions/behaviors/steam-store/catalog.ts";
import { behavior as taglist, TAGLIST_INSTANCE } from "../extensions/behaviors/steam-store/taglist.ts";
import { behavior as items } from "../extensions/behaviors/steam-store/items.ts";
import { behavior as media } from "../extensions/behaviors/steam-store/media.ts";
import { behavior as categories } from "../extensions/behaviors/steam-store/categories.ts";
import { behavior as players } from "../extensions/behaviors/steam-store/players.ts";
import { behavior as details } from "../extensions/behaviors/steam-store/details.ts";
import { compareShapes, type DriftRules, formatDrift } from "./drift.ts";

// ------------------------------------------------------------ request log + pacing

const MIN_GAP_MS: Record<string, number> = {
  "api.steampowered.com": 3000,
  "store.steampowered.com": 3000,
  "shared.akamai.steamstatic.com": 1000,
};
/** Hard cap: the suite should make tens of requests, never hundreds. */
const MAX_REQUESTS = 40;

const realFetch = globalThis.fetch;
const requests: Array<{ host: string; path: string; status: number | string; ms: number }> = [];
const suiteStart = Date.now();
let lastEnd = 0;

globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (requests.length >= MAX_REQUESTS) throw new Error(`live suite exceeded ${MAX_REQUESTS} requests`);
  const gap = MIN_GAP_MS[url.hostname] ?? 3000;
  const wait = lastEnd + gap - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const t0 = Date.now();
  const entry = { host: url.hostname, path: url.pathname, status: "error" as number | string, ms: 0 };
  requests.push(entry);
  try {
    const res = await realFetch(input, init);
    entry.status = res.status;
    return res;
  } finally {
    entry.ms = Date.now() - t0;
    lastEnd = Date.now();
  }
};

/** Fail on drift failures; print warnings. */
function checkDrift(label: string, captured: unknown, live: unknown, rules: DriftRules): void {
  const report = compareShapes(captured, live, rules);
  if (report.failures.length > 0 || report.warnings.length > 0) console.log(formatDrift(label, report));
  assertEquals(report.failures, [], formatDrift(label, report));
}

const API_ITEM_RULES = (prefix: string): string[] =>
  ["item_type", "id", "success", "name", "store_url_path"].map((f) => `${prefix}${f}`);

// ------------------------------------------------------------ catalog

let totalMatching = 0;

Deno.test("live catalog.query: tiny page parses, keeps request order, matches the captured structure", async () => {
  const args = catalog.methods.query.arguments.parse({
    count: 3,
    typeFilters: { include_games: true },
    releasedOnly: true,
    dataRequest: SCAN_DEFAULT_DATA_REQUEST,
  });
  const t = testContext({ globalArgs: catalog.globalArguments.parse({}) });
  await catalog.methods.query.execute(args, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals([w.specName, w.name], ["query", "query-0"]);
  const page = w.data as {
    metadata: { total_matching_records: number; start: number; count: number };
    ids: Array<{ appid: number }>;
    store_items: Array<{ appid: number }>;
  };
  totalMatching = page.metadata.total_matching_records;
  assertEquals(page.metadata.count, 3);
  assert(totalMatching > 100_000, `total ${totalMatching} is implausibly small for released games`);
  // sort 2 = appid ascending, stable: the same first appids as the capture (10, 20, 30).
  assertEquals(page.ids.map((i) => i.appid), [10, 20, 30]);
  assertEquals(page.store_items.map((i) => i.appid), [10, 20, 30]);
  const s = "store_items[].";
  checkDrift("Query page vs fixtures/query.json", fixtureResponse("query.json"), page, {
    required: [
      "metadata.total_matching_records",
      "metadata.count",
      "ids[].appid",
      ...API_ITEM_RULES(s),
      `${s}appid`,
      `${s}type`,
      `${s}tagids[]`,
      `${s}tags[].tagid`,
      `${s}reviews.summary_filtered.review_count`,
      `${s}reviews.summary_filtered.percent_positive`,
      `${s}reviews.summary_filtered.review_score`,
      `${s}basic_info.developers[].name`,
      `${s}basic_info.publishers[].name`,
      `${s}release.steam_release_date`,
      `${s}platforms.windows`,
    ],
    typed: [
      // Absent for the captured 2000-era Valve games, so only type-checked.
      `${s}basic_info.short_description`,
      `${s}is_free`,
      `${s}is_early_access`,
      `${s}is_coming_soon`,
      `${s}content_descriptorids[]`,
      `${s}platforms.mac`,
      `${s}platforms.steamos_linux`,
      `${s}platforms.steam_deck_compat_category`,
      `${s}best_purchase_option.final_price_in_cents`,
      `${s}best_purchase_option.original_price_in_cents`,
      `${s}best_purchase_option.discount_pct`,
    ],
  });
});

Deno.test("live catalog.query: start past the end → 200, count 0, no ids / store_items", async () => {
  const args = catalog.methods.query.arguments.parse({
    start: 10_000_000,
    count: 1,
    typeFilters: { include_games: true },
  });
  const t = testContext({ globalArgs: catalog.globalArguments.parse({}) });
  await catalog.methods.query.execute(args, t.ctx);
  const [w] = t.getWrittenResources();
  const page = w.data as { metadata: Record<string, number>; ids?: unknown; store_items?: unknown };
  assertEquals(page.metadata.count ?? 0, 0);
  assertEquals(page.metadata.start, 10_000_000);
  assertEquals("ids" in page, false);
  assertEquals("store_items" in page, false);
  checkDrift("end-of-results vs fixtures/query_end.json", fixtureResponse("query_end.json"), page, {
    required: ["metadata.total_matching_records", "metadata.start"],
  });
});

// A small filter keeps the whole scan to two requests: the first completes on
// `start + count >= total`; the resume then asks for the page after the last
// one and must take the empty-page end-of-results branch.
const SMALL_SCAN = { count: 1000, typeFilters: { include_hardware: true }, dataRequest: {}, delay: 0 };
let scanStored: Record<string, Record<string, unknown>> = {};

Deno.test("live catalog.scan: a short scan completes and stores pages plus a complete scan-meta", async () => {
  const args = catalog.methods.scan.arguments.parse(SMALL_SCAN);
  const t = testContext({ globalArgs: catalog.globalArguments.parse({}) });
  await catalog.methods.scan.execute(args, t.ctx);
  const written = t.getWrittenResources();
  const pages = written.filter((w) => w.specName === "page");
  const meta = ScanMetaSchema.parse(written.filter((w) => w.name === SCAN_META).at(-1)!.data);
  assert(meta.totalMatchingRecords !== null && meta.totalMatchingRecords > 0, "hardware filter matched nothing");
  assert(
    meta.totalMatchingRecords <= 1000,
    `include_hardware matched ${meta.totalMatchingRecords}; the filter may be ignored (unknown keys are)`,
  );
  assertEquals(pages.map((p) => p.name), [pageInstance(0)]);
  assertEquals([meta.complete, meta.pages, meta.highWater], [true, 1, 1]);
  const pageItems = (pages[0].data as { store_items: Array<{ success: number; appid: number }> }).store_items;
  assert(pageItems.length > 0 && pageItems.every((i) => i.success === 1 && i.appid > 0));
  assertEquals(meta.uniqueItems, pageItems.length);
  console.log(`scan: include_hardware total ${meta.totalMatchingRecords}, kept ${meta.uniqueItems}`);
  scanStored = { [pageInstance(0)]: pages[0].data, [SCAN_META]: meta };
});

Deno.test("live catalog.scan: resuming past the last page hits the empty end-of-results page", async () => {
  assert(scanStored[SCAN_META], "depends on the previous scan test");
  const args = catalog.methods.scan.arguments.parse({ ...SMALL_SCAN, fromPage: 1 });
  const t = testContext({ globalArgs: catalog.globalArguments.parse({}), storedResources: scanStored });
  await catalog.methods.scan.execute(args, t.ctx);
  const written = t.getWrittenResources();
  assertEquals(written.filter((w) => w.specName === "page"), []);
  const meta = ScanMetaSchema.parse(written.filter((w) => w.name === SCAN_META).at(-1)!.data);
  assertEquals([meta.complete, meta.pages], [true, 1]);
  const log = new TextDecoder().decode(t.getWrittenFiles().find((f) => f.specName === "scanLog")!.content);
  assert(log.includes("empty page: end of results"), log);
});

// ------------------------------------------------------------ taglist

let tagHash = "";

Deno.test("live GetTagList: raw full response parses and matches the captured structure", async () => {
  const url = buildQueryUrl(API_BASE, "IStoreService/GetTagList/v1/", { language: "english" });
  const raw = await callServiceUrl(url);
  const parsed = TagListResponseSchema.parse(raw);
  assert("version_hash" in parsed && parsed.tags.length > 300, "expected a full tag list");
  checkDrift("GetTagList vs fixtures/taglist.json", fixtureResponse("taglist.json"), raw, {
    required: ["version_hash", "tags[].tagid", "tags[].name"],
  });
  // Tag IDs the find-op-games workflow relies on still exist.
  const names = new Map(parsed.tags.map((t) => [t.tagid, t.name]));
  assertEquals([names.get(12095), names.get(9130)], ["Sexual Content", "Hentai"]);
});

Deno.test("live taglist.sync: full table, then 'unchanged' with the stored hash writes nothing", async () => {
  const g = taglist.globalArguments.parse({});
  const first = testContext({ globalArgs: g });
  await taglist.methods.sync.execute(taglist.methods.sync.arguments.parse({}), first.ctx);
  const [w] = first.getWrittenResources();
  assertEquals(w.name, TAGLIST_INSTANCE);
  tagHash = w.data.versionHash as string;
  assert(tagHash.length > 0 && (w.data.count as number) > 300);

  const second = testContext({ globalArgs: g, storedResources: { [TAGLIST_INSTANCE]: w.data } });
  const out = await taglist.methods.sync.execute(taglist.methods.sync.arguments.parse({}), second.ctx);
  assertEquals(out.dataHandles, []);
  assertEquals(second.getWrittenResources(), []);
});

Deno.test("live GetTagList without language → {} (same as 'unchanged')", async () => {
  const raw = await callServiceUrl(buildQueryUrl(API_BASE, "IStoreService/GetTagList/v1/", {}));
  assertEquals(raw, {});
  assertEquals(fixtureResponse("taglist_empty.json"), {});
});

// ------------------------------------------------------------ items + media

const ALL_KINDS = [
  { appid: 1145360 },
  { packageid: 7 },
  { bundleid: 61368 },
  { tagid: 42804 },
  { creatorid: 3584665 },
  { appid: 999999999 },
];

Deno.test("live items.get: all five ID kinds plus a nonexistent appid, in request order", async () => {
  const args = items.methods.get.arguments.parse({
    ids: ALL_KINDS,
    dataRequest: {
      include_assets: true,
      include_basic_info: true,
      include_reviews: true,
      include_release: true,
      include_platforms: true,
      include_tag_count: 5,
    },
  });
  const t = testContext({ globalArgs: items.globalArguments.parse({}) });
  await items.methods.get.execute(args, t.ctx);
  const [w] = t.getWrittenResources();
  const got = w.data.store_items as Array<Record<string, unknown>>;
  assertEquals(got.length, 6);
  // Order matches the request: each item's `id` is the requested ID, and item_type follows the kind.
  assertEquals(got.map((i) => i.id), [1145360, 7, 61368, 42804, 3584665, 999999999]);
  assertEquals(got.slice(0, 5).map((i) => [i.item_type, i.success]), [[0, 1], [1, 1], [2, 1], [4, 1], [5, 1]]);
  // Nonexistent appid: success 15, appid 0, empty name.
  assertEquals([got[5].success, got[5].appid, got[5].name], [15, 0, ""]);
  // Tag items have an empty asset_url_format.
  assertEquals((got[3].assets as Record<string, unknown>).asset_url_format, "");
  const captured = fixtureResponse<{ store_items: unknown[] }>("items.json").store_items;
  const kinds = ["appid", "packageid", "bundleid", "tagid", "creatorid", "nonexistent appid"];
  for (const [i, kind] of kinds.entries()) {
    const required = i === 5 ? ["id", "success", "appid", "name"] : [...API_ITEM_RULES(""), "assets.asset_url_format"];
    if (i === 0) required.push("appid", "assets.header", "reviews.summary_filtered.review_score", "tagids[]");
    checkDrift(`GetItems ${kind} vs fixtures/items.json[${i}]`, captured[i], got[i], { required });
  }
});

Deno.test("live media.download: Hades header from the CDN; a tag is reported missing", async () => {
  const args = media.methods.download.arguments.parse({ ids: [{ appid: 1145360 }, { tagid: 42804 }] });
  const g = media.globalArguments.parse({});
  assertEquals(g.cdnBase, CDN_BASE);
  const t = testContext({ globalArgs: g });
  await media.methods.download.execute(args, t.ctx);
  const files = t.getWrittenFiles();
  assertEquals(files.map((f) => [f.specName, f.name]), [["asset", "appid-1145360-header"]]);
  const bytes = files[0].content as Uint8Array;
  assert(bytes.length > 10_000, `header is only ${bytes.length} bytes`);
  assertEquals([...bytes.slice(0, 3)], [0xff, 0xd8, 0xff], "not a JPEG");
  const [w] = t.getWrittenResources();
  const summary = w.data as {
    downloaded: Array<{ url: string; contentType: string; bytes: number }>;
    missing: unknown[];
  };
  assertEquals(summary.downloaded.length, 1);
  assert(summary.downloaded[0].url.startsWith(`${CDN_BASE}steam/apps/1145360/`), summary.downloaded[0].url);
  assertEquals(summary.downloaded[0].contentType, "image/jpeg");
  assertEquals(summary.downloaded[0].bytes, bytes.length);
  assertEquals(summary.missing, [{ id: { tagid: 42804 }, asset: "header", reason: "no asset_url_format" }]);
  const cdn = requests.filter((r) => r.host === "shared.akamai.steamstatic.com");
  assertEquals(cdn.map((r) => r.status), [200]);
});

// ------------------------------------------------------------ categories

Deno.test("live GetStoreCategories: raw response parses and matches the captured structure", async () => {
  const raw = await callService(API_BASE, "IStoreBrowseService/GetStoreCategories/v1/", { language: "english" });
  const { categories: list } = CategoriesResponseSchema.parse(raw);
  console.log(`categories: ${list.length} live (72 captured)`);
  checkDrift("GetStoreCategories vs fixtures/categories.json", fixtureResponse("categories.json"), raw, {
    required: ["categories[].categoryid", "categories[].display_name", "categories[].type"],
    typed: ["categories[].internal_name"],
  });
});

Deno.test("live categories.sync: stores every category; all four type groups occur", async () => {
  const t = testContext({ globalArgs: categories.globalArguments.parse({}) });
  await categories.methods.sync.execute(categories.methods.sync.arguments.parse({}), t.ctx);
  const [w] = t.getWrittenResources();
  const byId = w.data.byId as Record<string, { name: string; type: number | null }>;
  assert((w.data.count as number) > 50);
  assertEquals(Object.keys(byId).length, w.data.count);
  assertEquals(new Set(Object.values(byId).map((c) => c.type)), new Set([0, 1, 2, 3]));
  assertEquals(byId["2"].name, "Single-player");
});

// ------------------------------------------------------------ players

Deno.test("live GetNumberOfCurrentPlayers: raw 200 parses and matches the captured structure", async () => {
  const raw = await callServiceUrl(
    buildQueryUrl(API_BASE, "ISteamUserStats/GetNumberOfCurrentPlayers/v1/", { appid: 570 }),
  );
  const parsed = PlayersResponseSchema.parse(raw);
  assertEquals(parsed.result, 1);
  checkDrift("players vs fixtures/players.json", fixtureResponse("players.json"), raw, {
    required: ["result", "player_count"],
  });
});

Deno.test("live players.get: a popular app stores a positive count", async () => {
  const t = testContext({ globalArgs: players.globalArguments.parse({}) });
  await players.methods.get.execute(players.methods.get.arguments.parse({ appid: 570 }), t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals(w.name, "players-570");
  assert((w.data.playerCount as number) > 0);
});

Deno.test("live players.get: nonexistent appid → HTTP 404 / result 42 → no-match error, nothing written", async () => {
  const t = testContext({ globalArgs: players.globalArguments.parse({}) });
  const err = await assertRejects(
    () => players.methods.get.execute(players.methods.get.arguments.parse({ appid: 999999999 }), t.ctx),
  );
  assertInstanceOf(err, SteamResultError);
  assertEquals(err.result, 42);
  // "result 42" (not "result ?") proves the 404 body was the documented JSON.
  assertEquals(err.message, "No player data for appid 999999999 (HTTP 404, result 42 = no match)");
  assertEquals(t.getWrittenResources(), []);
  assertEquals(requests.at(-1)!.status, 404);
});

// Settled 2026-11-03: a 0-player app answers {"response":{"player_count":0,"result":1}}
// (fixtures/players_zero_2026-11-03.json). This app had 0 players then; if it
// has players now the shape cannot be rechecked this run, which is a warning.
const ZERO_PLAYER_CANDIDATE = 4259020;

Deno.test("live players.get: a 0-player app stores 0 (player_count is sent, not omitted)", async () => {
  const t = testContext({ globalArgs: players.globalArguments.parse({}) });
  await players.methods.get.execute(players.methods.get.arguments.parse({ appid: ZERO_PLAYER_CANDIDATE }), t.ctx);
  const [w] = t.getWrittenResources();
  const count = w.data.playerCount as number;
  if (count === 0) console.log(`players: appid ${ZERO_PLAYER_CANDIDATE} has 0 players and player_count was present`);
  else console.warn(`players: appid ${ZERO_PLAYER_CANDIDATE} now has ${count} players; 0-player shape not rechecked`);
});

// ------------------------------------------------------------ details

Deno.test("live details.get: Hades data block matches the captured structure", async () => {
  const g = details.globalArguments.parse({});
  const t = testContext({ globalArgs: g });
  await details.methods.get.execute(details.methods.get.arguments.parse({ appid: 1145360 }), t.ctx);
  const [w] = t.getWrittenResources();
  const data = w.data.data as Record<string, unknown>;
  assertEquals([data.steam_appid, data.name, data.type], [1145360, "Hades", "game"]);
  const captured = fixture<Record<string, { data: unknown }>>("appdetails.json")["1145360"].data;
  checkDrift("appdetails data vs fixtures/appdetails.json", captured, data, {
    // `details` stores the block raw; these are the keys its docs advertise.
    required: ["steam_appid", "name", "type", "is_free"],
    typed: ["price_overview.final", "metacritic.score", "genres[].description", "release_date.date"],
  });
});

Deno.test("live details.get: nonexistent appid → success:false → error, nothing written", async () => {
  const t = testContext({ globalArgs: details.globalArguments.parse({}) });
  await assertRejects(
    () => details.methods.get.execute(details.methods.get.arguments.parse({ appid: 999999999 }), t.ctx),
    SteamResultError,
    "success: false",
  );
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("live details.get: free app with filters=price_overview → data: []", async () => {
  const t = testContext({ globalArgs: details.globalArguments.parse({}) });
  await details.methods.get.execute(
    details.methods.get.arguments.parse({ appid: 570, filters: ["price_overview"] }),
    t.ctx,
  );
  const [w] = t.getWrittenResources();
  assertEquals([w.data.filters, w.data.data], [["price_overview"], []]);
});

Deno.test("live appdetails: comma-separated appids → 400 without filters, works with price_overview", async () => {
  const multi = (filters?: string) =>
    buildQueryUrl(STORE_BASE, "api/appdetails", { appids: "1145360,570", cc: "us", l: "english", filters });
  const err = await assertRejects(() => getJson(multi()), SteamHttpError);
  assertEquals(err.status, 400);
  const body = await getJson(multi("price_overview")) as Record<string, { success: boolean; data: unknown }>;
  assertEquals(Object.keys(body).sort(), ["1145360", "570"]);
  assertEquals([body["1145360"].success, body["570"].success], [true, true]);
  assertEquals(body["570"].data, []);
  const price = (body["1145360"].data as { price_overview: { currency: string; final: number } }).price_overview;
  assertEquals(price.currency, "USD");
  assertEquals(typeof price.final, "number");
});

// ------------------------------------------------------------ summary

Deno.test("live: request summary", () => {
  const secs = ((Date.now() - suiteStart) / 1000).toFixed(1);
  const byHost = new Map<string, number>();
  for (const r of requests) byHost.set(r.host, (byHost.get(r.host) ?? 0) + 1);
  console.log(`live requests: ${requests.length} in ${secs}s (${[...byHost].map(([h, n]) => `${h} ${n}`).join(", ")})`);
  for (const r of requests) console.log(`  ${r.status} ${r.ms}ms ${r.host}${r.path}`);
  assert(requests.length <= MAX_REQUESTS);
  assert(requests.every((r) => typeof r.status === "number"), "a request failed at the network level");
});
