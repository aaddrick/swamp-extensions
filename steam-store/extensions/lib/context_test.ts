// Tests for httpOptions: how a behavior run wires swamp's abort signal, the
// retry logger and the `_http` test seam into the HTTP client.
import { assertEquals, assertRejects, assertStrictEquals } from "@std/assert";
import { fixture, json, stubFetch, testContext, UnroutedRequestError } from "../../fixtures/helpers.ts";
import { behavior as players } from "../behaviors/steam-store/players.ts";
import { httpOptions, type Logger } from "./context.ts";

const API = "https://api.example.test";
const PLAYERS = "/ISteamUserStats/GetNumberOfCurrentPlayers/v1/";

/** A logger that records warnings and ignores the rest. */
function recordingLogger() {
  const warnings: [string, Record<string, unknown> | undefined][] = [];
  const logger: Logger = {
    info: () => {},
    debug: () => {},
    warning: (message, props) => void warnings.push([message, props]),
  };
  return { logger, warnings };
}

Deno.test("httpOptions: with no seam the signal is ctx.signal itself", () => {
  const ac = new AbortController();
  const { logger } = recordingLogger();
  const opts = httpOptions({}, { signal: ac.signal, logger });
  assertStrictEquals(opts.signal, ac.signal);
  assertEquals([opts.fetch, opts.sleep, opts.retryDelaysMs], [undefined, undefined, undefined]);
});

Deno.test("httpOptions: a seam signal is combined with ctx.signal, never replaces it", () => {
  const { logger } = recordingLogger();

  const ctxAc = new AbortController();
  const seamAc = new AbortController();
  const a = httpOptions({ _http: { signal: seamAc.signal } }, { signal: ctxAc.signal, logger });
  assertEquals(a.signal?.aborted, false);
  const ctxReason = new Error("swamp cancelled the run");
  ctxAc.abort(ctxReason);
  assertStrictEquals(a.signal?.reason, ctxReason);

  const ctxAc2 = new AbortController();
  const seamAc2 = new AbortController();
  const b = httpOptions({ _http: { signal: seamAc2.signal } }, { signal: ctxAc2.signal, logger });
  const seamReason = new Error("stub aborted");
  seamAc2.abort(seamReason);
  assertStrictEquals(b.signal?.reason, seamReason);
});

Deno.test("httpOptions: onRetry logs a warning with reason, attempt and seconds", () => {
  const { logger, warnings } = recordingLogger();
  const opts = httpOptions({}, { signal: new AbortController().signal, logger });
  opts.onRetry!({ attempt: 2, delayMs: 20_000, reason: "HTTP 503", url: `${API}/x` });
  assertEquals(warnings, [
    ["Request failed ({reason}); retry {attempt} in {seconds}s", { reason: "HTTP 503", attempt: 2, seconds: 20 }],
  ]);
});

Deno.test("httpOptions: seam fetch, sleep, delays and onRetry override the defaults", () => {
  const { logger, warnings } = recordingLogger();
  const fetch = (() => Promise.reject(new Error("unused"))) as typeof globalThis.fetch;
  const sleep = () => Promise.resolve();
  const seen: number[] = [];
  const opts = httpOptions(
    { _http: { fetch, sleep, retryDelaysMs: [1], onRetry: ({ attempt }) => void seen.push(attempt) } },
    { signal: new AbortController().signal, logger },
  );
  assertStrictEquals(opts.fetch, fetch);
  assertStrictEquals(opts.sleep, sleep);
  assertEquals(opts.retryDelaysMs, [1]);
  opts.onRetry!({ attempt: 1, delayMs: 1, reason: "r", url: "u" });
  assertEquals([seen, warnings], [[1], []]);
});

Deno.test("players.get: aborting ctx.signal stops the run with that reason and writes nothing", async () => {
  const ac = new AbortController();
  const reason = new Error("swamp cancelled the run");
  const { http, calls, sleeps } = stubFetch({
    [PLAYERS]: [
      () => {
        // swamp cancels while the first (failing) request is in flight.
        ac.abort(reason);
        return json({}, 503);
      },
      () => fixture("players.json"),
    ],
  });
  const t = testContext({ globalArgs: { baseUrl: API }, signal: ac.signal });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
    Error,
    "swamp cancelled the run",
  );
  assertStrictEquals(err, reason);
  // One request, one (injected) backoff; the retry is never sent.
  assertEquals([calls.length, sleeps], [1, [10_000]]);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("players.get: a retried request logs the 'Request failed … retry' warning", async () => {
  const { http, calls, sleeps } = stubFetch({
    [PLAYERS]: [() => json({}, 503), () => fixture("players.json")],
  });
  const t = testContext({ globalArgs: { baseUrl: API } });
  await players.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  assertEquals([calls.length, sleeps], [2, [10_000]]);
  assertEquals(
    t.getLogsByLevel("warning").map((l) => [l.message, l.args]),
    [["Request failed ({reason}); retry {attempt} in {seconds}s", [{ reason: "HTTP 503", attempt: 1, seconds: 10 }]]],
  );
  const [w] = t.getWrittenResources();
  assertEquals([w.data.appid, w.data.playerCount], [570, 320905]);
});

Deno.test("players.get: an unrouted request through a behavior is not retried", async () => {
  // The stub's signal still reaches the client through httpOptions, combined with ctx.signal.
  const reported: UnroutedRequestError[] = [];
  const { http, calls, sleeps, unrouted } = stubFetch(
    { "/no/such/route/": () => ({ response: {} }) },
    { onUnrouted: (e) => void reported.push(e) },
  );
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(
    () => players.methods.get.execute({ appid: 570, _http: http }, t.ctx),
    UnroutedRequestError,
  );
  assertStrictEquals(reported[0], err);
  assertEquals([calls.length, sleeps, unrouted], [1, [], [`${API}${PLAYERS}?appid=570`]]);
  assertEquals(t.getWrittenResources(), []);
});
