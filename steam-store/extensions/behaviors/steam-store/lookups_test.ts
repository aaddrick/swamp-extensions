// Tests for the single-request lookups: categories, players, details.
import { assertEquals, assertInstanceOf, assertRejects, assertThrows } from "@std/assert";
import { fixture, json, stubFetch, testContext } from "../../../fixtures/helpers.ts";
import { SteamHttpError, SteamResultError } from "../../lib/steam.ts";
import { behavior as categories } from "./categories.ts";
import { behavior as details } from "./details.ts";
import { behavior as players } from "./players.ts";

const API = "https://api.example.test";
const STORE = "https://store.example.test";
const PLAYERS = "/ISteamUserStats/GetNumberOfCurrentPlayers/v1/";

Deno.test("method arguments are strict: a typo'd key is rejected, not stripped", () => {
  assertEquals(categories.methods.sync.arguments.parse({}), {});
  assertThrows(() => categories.methods.sync.arguments.parse({ typo: 1 }));
  assertEquals(players.methods.get.arguments.parse({ appid: 570 }), { appid: 570 });
  assertThrows(() => players.methods.get.arguments.parse({ appid: 570, typo: 1 }));
  assertEquals(details.methods.get.arguments.parse({ appid: 10, filters: ["price_overview"] }).filters, [
    "price_overview",
  ]);
  // `filter:` (singular) would otherwise be dropped and fetch the full payload.
  assertThrows(() => details.methods.get.arguments.parse({ appid: 10, filter: ["price_overview"] }));
  assertThrows(() => details.methods.get.arguments.parse({ appid: 10, typo: 1 }));
});

Deno.test("details.get: appid must be a single number (one app per request)", () => {
  const args = details.methods.get.arguments;
  assertThrows(() => args.parse({ appid: [10, 20] }));
  assertThrows(() => args.parse({ appid: "10,20" }));
  assertThrows(() => args.parse({ appid: "10" }));
});

Deno.test("categories.sync: real captured list → 72 entries keyed by id", async () => {
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetStoreCategories/v1/": () => fixture("categories.json"),
  });
  // Non-default language: proves it is sent and stored, not hard-coded. (The
  // capture itself is English; only the request/storage path is under test.)
  const t = testContext({ globalArgs: { language: "german", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  const byId = w.data.byId as Record<string, { name: string; type: number | null; internal_name: string | null }>;
  assertEquals([w.name, w.data.language, w.data.count], ["categories", "german", 72]);
  assertEquals(Object.keys(byId).length, 72);
  assertEquals(calls[0].inputJson, { language: "german" });
  // One captured category of each `type` group named in the module doc.
  assertEquals(byId["10"], { name: "Game demo", type: 0, internal_name: "Game Demo" });
  assertEquals(byId["2"], { name: "Single-player", type: 1, internal_name: "Single-player" });
  assertEquals(byId["50"], { name: "Additional High-Quality Audio", type: 2, internal_name: "High-Quality Audio" });
  assertEquals(byId["28"], { name: "Full controller support", type: 3, internal_name: "Full Controller Support" });
});

Deno.test("categories.sync: a category without `type` stores type null", async () => {
  // Derived from the capture: Steam omits default values, so an absent `type`
  // must become null, not be dropped or defaulted. Hand-edited copy of category 2.
  const captured = fixture<{ response: { categories: Array<Record<string, unknown>> } }>("categories.json");
  const single = captured.response.categories.find((c) => c.categoryid === 2)!;
  delete single.type;
  const { http } = stubFetch({
    "/IStoreBrowseService/GetStoreCategories/v1/": () => ({ response: { categories: [single] } }),
  });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals(w.data.byId, { "2": { name: "Single-player", type: null, internal_name: "Single-player" } });
  assertEquals(w.data.count, 1);
});

Deno.test("categories.sync: an empty category list is an error and nothing is written", async () => {
  const { http } = stubFetch({
    "/IStoreBrowseService/GetStoreCategories/v1/": () => ({ response: { categories: [] } }),
  });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await assertRejects(() => categories.methods.sync.execute({ _http: http }, t.ctx), Error, "returned no categories");
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: real 200 response stores the count", async () => {
  const { http, calls } = stubFetch({ [PLAYERS]: () => fixture("players.json") });
  const t = testContext({ globalArgs: { baseUrl: API } });
  await players.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.appid, w.data.playerCount], ["players-570", 570, 320905]);
  assertEquals(calls[0].url.searchParams.get("appid"), "570");
});

Deno.test("players.get: real 404 / result 42 is a no-match error, never 0 players", async () => {
  const { http, calls } = stubFetch({ [PLAYERS]: () => json(fixture("players_404.json"), 404) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(() => players.methods.get.execute({ appid: 999999999, _http: http }, t.ctx));
  assertInstanceOf(err, SteamResultError);
  assertEquals(err.result, 42);
  assertEquals(err.message, "No player data for appid 999999999 (HTTP 404, result 42 = no match)");
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url.searchParams.get("appid"), "999999999");
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: a 404 with a non-JSON body is still a no-match error", async () => {
  const { http, calls } = stubFetch({ [PLAYERS]: () => new Response("<html>Not Found</html>", { status: 404 }) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 999999999, _http: http }, t.ctx),
    SteamResultError,
    "HTTP 404, result ?",
  );
  assertEquals(err.result, 42);
  assertEquals(calls.length, 1);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: a non-404 HTTP error (403) is rethrown, not reported as result 42", async () => {
  const { http, calls } = stubFetch({ [PLAYERS]: () => json({ response: { result: 42 } }, 403) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
    SteamHttpError,
  );
  assertEquals(err.status, 403);
  assertEquals(calls.length, 1);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: HTTP 200 with a non-OK result is an error carrying that result", async () => {
  // player_count present, so only the result check can reject this body.
  const { http } = stubFetch({ [PLAYERS]: () => ({ response: { result: 2, player_count: 5 } }) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
    SteamResultError,
    "result 2",
  );
  assertEquals(err.result, 2);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: real captured 0-player response stores 0", async () => {
  // Captured live 2026-11-03 (appid 4259020): Steam sends `player_count: 0`
  // explicitly; it is not omitted as a protobuf default.
  const { http, calls } = stubFetch({ [PLAYERS]: () => fixture("players_zero_2026-11-03.json") });
  const t = testContext({ globalArgs: { baseUrl: API } });
  await players.methods.get.execute({ appid: 4259020, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.appid, w.data.playerCount], ["players-4259020", 4259020, 0]);
  assertEquals(calls.length, 1);
});

Deno.test("players.get: HTTP 200, result 1, no player_count is an error (pins a guess)", async () => {
  // Hand-written body. The test name keeps "pins a guess" because the mutation
  // ledger refers to it. Originally this guessed at the 0-player shape; that is
  // now captured (players_zero_2026-11-03.json: `player_count: 0` is present),
  // so a result-1 body without a count is not a known Steam answer. It stays an
  // error rather than being reported as 0 players.
  const { http } = stubFetch({ [PLAYERS]: () => ({ response: { result: 1 } }) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
    SteamResultError,
    "result 1",
  );
  assertEquals(err.result, 1);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("details.get: real captured appdetails stores the raw data block", async () => {
  const { http, calls } = stubFetch({ "/api/appdetails": () => fixture("appdetails.json") });
  // Non-default cc / l: proves they are sent and stored, not hard-coded. (The
  // capture itself is us/english; only the request/storage path is under test.)
  const t = testContext({ globalArgs: { cc: "gb", l: "german", baseUrl: STORE } });
  await details.methods.get.execute({ appid: 1145360, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  const data = w.data.data as { name: string; steam_appid: number; genres: unknown[] };
  assertEquals([w.name, data.name, data.steam_appid], ["details-1145360", "Hades", 1145360]);
  assertEquals([w.data.appid, w.data.cc, w.data.l, w.data.filters], [1145360, "gb", "german", null]);
  assertEquals(data, fixture<Record<string, { data: unknown }>>("appdetails.json")["1145360"].data);
  assertEquals(
    [...calls[0].url.searchParams.entries()],
    [["appids", "1145360"], ["cc", "gb"], ["l", "german"]],
  );
});

Deno.test("details.get: filters are comma-joined", async () => {
  // Hand-written body; the request shape is what is under test here. That
  // Steam answers `data: []` when a filter matches nothing is captured in
  // appdetails_free_price_overview_2026-11-03.json (next test).
  const { http, calls } = stubFetch({ "/api/appdetails": () => ({ "10": { success: true, data: [] } }) });
  const t = testContext({ globalArgs: { cc: "us", l: "english", baseUrl: STORE } });
  await details.methods.get.execute({ appid: 10, filters: ["price_overview", "metacritic"], _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.get("filters"), "price_overview,metacritic");
  const [w] = t.getWrittenResources();
  assertEquals([w.data.filters, w.data.data], [["price_overview", "metacritic"], []]);
});

Deno.test("details.get: real captured free app with filters=price_overview stores data []", async () => {
  // Captured live 2026-11-03: Dota 2 (free) has no price_overview, and Steam
  // answers `{"570":{"success":true,"data":[]}}`: success, with an empty array.
  const { http, calls } = stubFetch({
    "/api/appdetails": () => fixture("appdetails_free_price_overview_2026-11-03.json"),
  });
  const t = testContext({ globalArgs: { cc: "us", l: "english", baseUrl: STORE } });
  await details.methods.get.execute({ appid: 570, filters: ["price_overview"], _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.get("filters"), "price_overview");
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.filters, w.data.data], ["details-570", ["price_overview"], []]);
});

Deno.test("details.get: a response with no entry for the requested appid is an error", async () => {
  // Hand-written: a success:true entry keyed by a different appid than requested.
  const { http } = stubFetch({ "/api/appdetails": () => ({ "20": { success: true, data: {} } }) });
  const t = testContext({ globalArgs: { cc: "us", l: "english", baseUrl: STORE } });
  await assertRejects(
    () => details.methods.get.execute({ appid: 10, _http: http }, t.ctx),
    Error,
    "no entry for appid 10",
  );
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("details.get: real success:false response is an error and nothing is written", async () => {
  const { http } = stubFetch({ "/api/appdetails": () => fixture("appdetails_missing.json") });
  const t = testContext({ globalArgs: { cc: "us", l: "english", baseUrl: STORE } });
  await assertRejects(
    () => details.methods.get.execute({ appid: 999999999, _http: http }, t.ctx),
    SteamResultError,
    "success: false",
  );
  assertEquals(t.getWrittenResources(), []);
});
