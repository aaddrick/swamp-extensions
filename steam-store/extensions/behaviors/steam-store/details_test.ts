// Tests for `@aaddrick/steam-store/details` (store.steampowered.com/api/appdetails).
import { assert, assertEquals, assertMatch, assertRejects } from "@std/assert";
import { assertRejectsZod, assertZodError, clone, fixture, stubFetch, testContext } from "../../../fixtures/helpers.ts";
import { SteamHttpError, SteamResultError } from "../../lib/steam.ts";
import { behavior as details } from "./details.ts";

const STORE = "https://store.example.test";
const PATH = "/api/appdetails";
const G = { cc: "us", l: "english", baseUrl: STORE };

type Entries = Record<string, Record<string, unknown>>;

Deno.test("details: method arguments are strict: a typo'd key is rejected, not stripped", () => {
  assertEquals(details.methods.get.arguments.parse({ appid: 10, filters: ["price_overview"] }).filters, [
    "price_overview",
  ]);
  // `filter:` (singular) would otherwise be dropped and fetch the full payload.
  assertZodError(
    () => details.methods.get.arguments.parse({ appid: 10, filter: ["price_overview"] }),
    { code: "unrecognized_keys", path: [], keys: ["filter"] },
  );
  assertZodError(() => details.methods.get.arguments.parse({ appid: 10, typo: 1 }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["typo"],
  });
});

Deno.test("details.get: appid must be a single number (one app per request)", () => {
  const args = details.methods.get.arguments;
  for (const appid of [[10, 20], "10,20", "10"]) {
    assertZodError(() => args.parse({ appid }), { code: "invalid_type", path: ["appid"] });
  }
});

Deno.test('details: cc must be exactly two letters ("usa" is rejected)', () => {
  assertEquals(details.globalArguments.parse({ cc: "gb" }).cc, "gb");
  assertZodError(() => details.globalArguments.parse({ cc: "usa" }), { code: "too_big", path: ["cc"] });
});

Deno.test("details.get: real captured appdetails stores the raw data block", async () => {
  const { http, calls } = stubFetch({ [PATH]: () => fixture("appdetails.json") });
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
  const { http, calls } = stubFetch({ [PATH]: () => ({ "10": { success: true, data: [] } }) });
  const t = testContext({ globalArgs: G });
  await details.methods.get.execute({ appid: 10, filters: ["price_overview", "metacritic"], _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.get("filters"), "price_overview,metacritic");
  const [w] = t.getWrittenResources();
  assertEquals([w.data.filters, w.data.data], [["price_overview", "metacritic"], []]);
});

Deno.test("details.get: real captured free app with filters=price_overview stores data []", async () => {
  // Captured live 2026-11-03: Dota 2 (free) has no price_overview, and Steam
  // answers `{"570":{"success":true,"data":[]}}`: success, with an empty array.
  const { http, calls } = stubFetch({ [PATH]: () => fixture("appdetails_free_price_overview_2026-11-03.json") });
  const t = testContext({ globalArgs: G });
  await details.methods.get.execute({ appid: 570, filters: ["price_overview"], _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.get("filters"), "price_overview");
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.filters, w.data.data], ["details-570", ["price_overview"], []]);
});

Deno.test("details.get: filters: [] sends an empty filters= and stores filters []", async () => {
  // Pins current behavior: an empty list is not treated as "no filter". The
  // request carries `filters=` with an empty value, and the record stores
  // `filters: []` (not null). What Steam answers to an empty `filters=` has not
  // been captured; the body here is the captured price_overview answer for
  // appid 570, reused only so the request path completes.
  const { http, calls } = stubFetch({ [PATH]: () => fixture("appdetails_free_price_overview_2026-11-03.json") });
  const t = testContext({ globalArgs: G });
  await details.methods.get.execute({ appid: 570, filters: [], _http: http }, t.ctx);
  assertEquals(calls.length, 1);
  assertEquals(
    [...calls[0].url.searchParams.entries()],
    [["appids", "570"], ["cc", "us"], ["l", "english"], ["filters", ""]],
  );
  const [w] = t.getWrittenResources();
  assertEquals(w.data.filters, []);
});

Deno.test("details.get: success true with no data stores data null", async () => {
  // Derived, not a captured shape: the captured free-app answer
  // (appdetails_free_price_overview_2026-11-03.json) with `data` deleted.
  // Steam has not been seen to send this; the test pins current behavior,
  // which stores `data: null` rather than inventing an empty object.
  const body = clone(fixture<Entries>("appdetails_free_price_overview_2026-11-03.json"));
  delete body["570"].data;
  const { http } = stubFetch({ [PATH]: () => body });
  const t = testContext({ globalArgs: G });
  await details.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.data], ["details-570", null]);
});

Deno.test("details.get: a response with no entry for the requested appid is an error", async () => {
  // Hand-written: a success:true entry keyed by a different appid than requested.
  const { http } = stubFetch({ [PATH]: () => ({ "20": { success: true, data: {} } }) });
  const t = testContext({ globalArgs: G });
  await assertRejects(
    () => details.methods.get.execute({ appid: 10, _http: http }, t.ctx),
    Error,
    "no entry for appid 10",
  );
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("details.get: real success:false response is an error and nothing is written", async () => {
  const { http } = stubFetch({ [PATH]: () => fixture("appdetails_missing.json") });
  const t = testContext({ globalArgs: G });
  const err = await assertRejects(
    () => details.methods.get.execute({ appid: 999999999, _http: http }, t.ctx),
    SteamResultError,
    "success: false",
  );
  // Pins current behavior: appdetails carries no EResult, so the error's
  // result is 0. This differs from players, whose no-match error carries 42.
  assertEquals(err.result, 0);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("details.get: a malformed entry (success missing or a string) is a ZodError, nothing written", async () => {
  // Derived from the capture: appdetails.json with the entry's `success`
  // deleted, then set to the string "true".
  const variants: Array<[string, (e: Record<string, unknown>) => void]> = [
    ["success deleted", (e) => delete e.success],
    ['success "true"', (e) => (e.success = "true")],
  ];
  for (const [label, edit] of variants) {
    const body = clone(fixture<Entries>("appdetails.json"));
    edit(body["1145360"]);
    const { http, calls } = stubFetch({ [PATH]: () => body });
    const t = testContext({ globalArgs: G });
    await assertRejectsZod(() => details.methods.get.execute({ appid: 1145360, _http: http }, t.ctx), {
      code: "invalid_type",
      path: ["1145360", "success"],
    });
    assertEquals(calls.length, 1, label);
    assertEquals(t.getWrittenResources(), [], label);
  }
});

Deno.test("details.get: HTTP 400 is a SteamHttpError after one call and nothing is written", async () => {
  // Hand-written response: live, comma-separated appids without
  // filters=price_overview answer 400 (docs/api-notes.md); the body is not captured.
  const { http, calls, sleeps } = stubFetch({ [PATH]: () => new Response("", { status: 400 }) });
  const t = testContext({ globalArgs: G });
  const err = await assertRejects(
    () => details.methods.get.execute({ appid: 1145360, _http: http }, t.ctx),
    SteamHttpError,
  );
  assertEquals(err.status, 400);
  assertEquals(calls.length, 1);
  assertEquals(sleeps, []);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("details.get: defaults are cc us, l english and the real store host", async () => {
  const g = details.globalArguments.parse({});
  assertEquals(g, { cc: "us", l: "english" });
  assertEquals(g.baseUrl, undefined);
  // Routed by path, so a request to the wrong host still reaches the origin
  // assertion below and fails there, instead of going unrouted (which fails
  // the module and reports the test cancelled).
  const { http, calls } = stubFetch({ [PATH]: () => fixture("appdetails.json") });
  const t = testContext({ globalArgs: g });
  await details.methods.get.execute({ appid: 1145360, _http: http }, t.ctx);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url.origin, "https://store.steampowered.com");
  assertEquals(
    [...calls[0].url.searchParams.entries()],
    [["appids", "1145360"], ["cc", "us"], ["l", "english"]],
  );
  const [w] = t.getWrittenResources();
  assertEquals([w.data.cc, w.data.l], ["us", "english"]);
});

Deno.test("details.get: fetchedAt is the ISO time of the run", async () => {
  const { http } = stubFetch({ [PATH]: () => fixture("appdetails.json") });
  const t = testContext({ globalArgs: G });
  const before = Date.now();
  await details.methods.get.execute({ appid: 1145360, _http: http }, t.ctx);
  const after = Date.now();
  const fetchedAt = t.getWrittenResources()[0].data.fetchedAt as string;
  assertMatch(fetchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const at = Date.parse(fetchedAt);
  assert(before <= at && at <= after, `fetchedAt ${fetchedAt} is outside the run (${before}..${after})`);
});

Deno.test("details.get: logs what it fetches and what it stored", async () => {
  const { http } = stubFetch({ [PATH]: () => fixture("appdetails.json") });
  // Non-default cc, l and two filters, so a hard-coded or default value in the log shows.
  const t = testContext({ globalArgs: { cc: "gb", l: "german", baseUrl: STORE } });
  await details.methods.get.execute({ appid: 1145360, filters: ["basic", "price_overview"], _http: http }, t.ctx);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    [
      "Fetching appdetails for appid {appid} (cc {cc}, l {l}, filters {filters})",
      [{ appid: 1145360, cc: "gb", l: "german", filters: "basic,price_overview" }],
    ],
    ["Stored appdetails for appid {appid} as {instance}", [{ appid: 1145360, instance: "details-1145360" }]],
  ]);
});
