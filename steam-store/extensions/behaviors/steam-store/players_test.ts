// Tests for `@aaddrick/steam-store/players` (ISteamUserStats/GetNumberOfCurrentPlayers).
import { assert, assertEquals, assertInstanceOf, assertMatch, assertRejects } from "@std/assert";
import {
  assertRejectsZod,
  assertZodError,
  clone,
  fixture,
  json,
  stubFetch,
  testContext,
} from "../../../fixtures/helpers.ts";
import { SteamHttpError, SteamResultError, SteamRetryExhaustedError } from "../../lib/steam.ts";
import { behavior as players } from "./players.ts";

const API = "https://api.example.test";
const PLAYERS = "/ISteamUserStats/GetNumberOfCurrentPlayers/v1/";

Deno.test("players: method arguments are strict: a typo'd key is rejected, not stripped", () => {
  assertEquals(players.methods.get.arguments.parse({ appid: 570 }), { appid: 570 });
  assertZodError(() => players.methods.get.arguments.parse({ appid: 570, typo: 1 }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["typo"],
  });
});

Deno.test("players.get: appid must be positive (0 and -1 are rejected)", () => {
  const args = players.methods.get.arguments;
  assertEquals(args.parse({ appid: 1 }), { appid: 1 });
  assertZodError(() => args.parse({ appid: 0 }), { code: "too_small", path: ["appid"] });
  assertZodError(() => args.parse({ appid: -1 }), { code: "too_small", path: ["appid"] });
});

Deno.test("players.get: real 200 response stores the count", async () => {
  const { http, calls } = stubFetch({ [PLAYERS]: () => fixture("players.json") });
  const t = testContext({ globalArgs: { baseUrl: API } });
  await players.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.appid, w.data.playerCount], ["players-570", 570, 320905]);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].method, "GET");
  assertEquals(calls[0].url.origin + calls[0].url.pathname, API + PLAYERS);
  assertEquals([...calls[0].url.searchParams.entries()], [["appid", "570"]]);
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

Deno.test("players.get: a 404 carrying another result keeps that result and is not labelled no match", async () => {
  // Hand-written body: the captured 404 (players_404.json) with result 2
  // instead of 42. Only result 42 has been seen live; this pins how any other
  // code is passed through.
  const body = clone(fixture<{ response: { result: number } }>("players_404.json"));
  body.response.result = 2;
  const { http, calls } = stubFetch({ [PLAYERS]: () => json(body, 404) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
    SteamResultError,
  );
  assertEquals(err.result, 2);
  assertEquals(err.message, "No player data for appid 570 (HTTP 404, result 2)");
  assertEquals(calls.length, 1);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: a 404 with a non-JSON body is still a no-match error", async () => {
  // Hand-written body: an HTML error page in place of the JSON answer.
  const { http, calls } = stubFetch({ [PLAYERS]: () => new Response("<html>Not Found</html>", { status: 404 }) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 999999999, _http: http }, t.ctx),
    SteamResultError,
  );
  assertEquals(err.message, "No player data for appid 999999999 (HTTP 404, result ?)");
  assertEquals(err.result, 42);
  assertEquals(calls.length, 1);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: a non-404 HTTP error (400, 403, 405, 410) is rethrown, not reported as result 42", async () => {
  // Hand-written bodies and statuses. None of these is retried
  // (isRetryableStatus: only 408, 429 and >= 500), so each is one call with no
  // backoff. The body carries result 42 so a status check widened past 404
  // would turn it into a no-match SteamResultError and fail the class check.
  for (const status of [400, 403, 405, 410]) {
    const { http, calls, sleeps } = stubFetch({ [PLAYERS]: () => json({ response: { result: 42 } }, status) });
    const t = testContext({ globalArgs: { baseUrl: API } });
    const err = await assertRejects(
      () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
      SteamHttpError,
      undefined,
      `HTTP ${status}`,
    );
    assertEquals(err.status, status, `HTTP ${status}`);
    assertEquals(calls.length, 1, `HTTP ${status}`);
    assertEquals(sleeps, [], `HTTP ${status}`);
    assertEquals(t.getWrittenResources(), [], `HTTP ${status}`);
  }
});

Deno.test("players.get: HTTP 500 on every attempt exhausts the retries and writes nothing", async () => {
  // Hand-written status; the injected sleep records the backoff instead of waiting.
  const { http, calls, sleeps } = stubFetch({ [PLAYERS]: () => json({}, 500) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
    SteamRetryExhaustedError,
    "HTTP 500",
  );
  assertEquals(err.attempts, 6);
  assertEquals(calls.length, 6);
  assertEquals(sleeps, [10_000, 20_000, 30_000, 40_000, 50_000]);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: HTTP 200 with a non-OK result is an error carrying that result", async () => {
  // Hand-written body. player_count present, so only the result check can reject it.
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

Deno.test("players.get: a malformed 200 body (negative or string player_count) is a ZodError, nothing written", async () => {
  // Derived from the capture: players.json with `player_count` changed.
  for (const [bad, code] of [[-1, "too_small"], ["320905", "invalid_type"]] as const) {
    const body = clone(fixture<{ response: Record<string, unknown> }>("players.json"));
    body.response.player_count = bad;
    const { http, calls } = stubFetch({ [PLAYERS]: () => body });
    const t = testContext({ globalArgs: { baseUrl: API } });
    await assertRejectsZod(() => players.methods.get.execute({ appid: 570, _http: http }, t.ctx), {
      code,
      path: ["player_count"],
    });
    assertEquals(calls.length, 1, `player_count ${JSON.stringify(bad)}`);
    assertEquals(t.getWrittenResources(), [], `player_count ${JSON.stringify(bad)}`);
  }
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

Deno.test("players.get: with no baseUrl the real API host is used", async () => {
  assertEquals(players.globalArguments.parse({}), {});
  // Routed by path, so a request to the wrong host still reaches the origin
  // assertion below and fails there, instead of going unrouted (which fails
  // the module and reports the test cancelled).
  const { http, calls } = stubFetch({ [PLAYERS]: () => fixture("players.json") });
  const t = testContext({ globalArgs: {} });
  await players.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url.origin, "https://api.steampowered.com");
  assertEquals(t.getWrittenResources()[0].data.playerCount, 320905);
});

Deno.test("players.get: fetchedAt is the ISO time of the run", async () => {
  const { http } = stubFetch({ [PLAYERS]: () => fixture("players.json") });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const before = Date.now();
  await players.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  const after = Date.now();
  const fetchedAt = t.getWrittenResources()[0].data.fetchedAt as string;
  assertMatch(fetchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const at = Date.parse(fetchedAt);
  assert(before <= at && at <= after, `fetchedAt ${fetchedAt} is outside the run (${before}..${after})`);
});

Deno.test("players.get: logs what it fetches and the count it stored", async () => {
  const { http } = stubFetch({ [PLAYERS]: () => fixture("players.json") });
  const t = testContext({ globalArgs: { baseUrl: API } });
  await players.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Fetching the current player count for appid {appid}", [{ appid: 570 }]],
    ["Stored {count} players for appid {appid}", [{ count: 320905, appid: 570 }]],
  ]);
});
