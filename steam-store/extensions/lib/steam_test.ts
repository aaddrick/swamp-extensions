import { assert, assertEquals, assertRejects, assertStrictEquals, assertStringIncludes } from "@std/assert";
import { hang, json, stubFetch, UnroutedRequestError } from "../../fixtures/helpers.ts";
import {
  buildQueryUrl,
  buildServiceUrl,
  callService,
  getBytes,
  getJson,
  hashJson,
  isRetryableStatus,
  parseRetryAfter,
  SteamHttpError,
  SteamRetryExhaustedError,
  unwrapResponse,
} from "./steam.ts";

const BASE = "https://api.example.test";

Deno.test("buildServiceUrl encodes input_json as one query parameter", () => {
  const url = new URL(buildServiceUrl(BASE, "IStoreQueryService/Query/v1/", { query: { start: 0, sort: 2 } }));
  assertEquals(url.pathname, "/IStoreQueryService/Query/v1/");
  assertEquals([...url.searchParams.keys()], ["input_json"]);
  assertEquals(JSON.parse(url.searchParams.get("input_json")!), { query: { start: 0, sort: 2 } });
});

Deno.test("buildQueryUrl skips undefined values", () => {
  const url = new URL(buildQueryUrl(BASE, "x/", { language: "english", have_version_hash: undefined }));
  assertEquals([...url.searchParams.entries()], [["language", "english"]]);
});

Deno.test("unwrapResponse returns only an object .response", () => {
  assertEquals(unwrapResponse({ response: { a: 1 } }), { a: 1 });
  assertEquals(unwrapResponse({ response: {} }), {});
  assertEquals(unwrapResponse({ response: [] }), null);
  assertEquals(unwrapResponse({}), null);
  assertEquals(unwrapResponse(null), null);
});

Deno.test("backoff count and delays: 1 attempt + 5 retries at 10/20/30/40/50 s, then a typed error", async () => {
  const { http, calls, sleeps } = stubFetch({ "/m/": () => json({}, 503) });
  const err = await assertRejects(() => callService(BASE, "m/", {}, http), SteamRetryExhaustedError);
  assertEquals(calls.length, 6);
  assertEquals(sleeps, [10_000, 20_000, 30_000, 40_000, 50_000]);
  assertEquals(err.attempts, 6);
  assertStringIncludes(err.message, "HTTP 503");
});

Deno.test("transient failures then success return the unwrapped response", async () => {
  const reasons: string[] = [];
  const { http, calls, sleeps } = stubFetch({
    "/m/": [
      () => {
        throw new TypeError("connection reset");
      },
      () => new Response("<html>gateway</html>", { status: 200 }),
      () => ({ notResponse: true }),
      () => ({ response: { ok: 1 } }),
    ],
  });
  const opts = { ...http, onRetry: ({ reason }: { reason: string }) => void reasons.push(reason) };
  assertEquals(await callService(BASE, "m/", {}, opts), { ok: 1 });
  assertEquals(calls.length, 4);
  assertEquals(sleeps, [10_000, 20_000, 30_000]);
  assertEquals(reasons, [
    "TypeError: connection reset",
    "response body is not JSON",
    "body has no `response` object",
  ]);
});

Deno.test("non-retryable status fails on the first attempt with status and body", async () => {
  const { http, calls } = stubFetch({ "/m/": () => json({ response: { result: 42 } }, 404) });
  const err = await assertRejects(() => callService(BASE, "m/", {}, http), SteamHttpError);
  assertEquals(calls.length, 1);
  assertEquals(err.status, 404);
  assertEquals(err.body, { response: { result: 42 } });
});

Deno.test("HTTP 400 and 405 are not retried", async () => {
  for (const status of [400, 405]) {
    const { http, calls } = stubFetch({ "/m/": () => new Response("bad", { status }) });
    const err = await assertRejects(() => callService(BASE, "m/", {}, http), SteamHttpError);
    assertEquals([calls.length, err.status, err.body], [1, status, "bad"]);
  }
});

Deno.test("429 Retry-After longer than the backoff is honoured", async () => {
  const { http, sleeps } = stubFetch({
    "/m/": [() => json({}, 429, { "retry-after": "90" }), () => ({ response: {} })],
  });
  await callService(BASE, "m/", {}, http);
  assertEquals(sleeps, [90_000]);
});

Deno.test("parseRetryAfter handles seconds, dates and junk", () => {
  assertEquals(parseRetryAfter("5"), 5000);
  assertEquals(parseRetryAfter(null), undefined);
  assertEquals(parseRetryAfter("soon"), undefined);
  assertEquals(parseRetryAfter("Thu, 01 Jan 1970 00:01:00 GMT", 0), 60_000);
  // A date already in the past means "retry now", never a negative wait.
  assertEquals(parseRetryAfter("Thu, 01 Jan 1970 00:00:00 GMT", 60_000), 0);
});

Deno.test("an aborted signal stops retrying", async () => {
  const ac = new AbortController();
  const reason = new Error("cancelled");
  const { http, calls } = stubFetch({ "/m/": () => json({}, 500) });
  const err = await assertRejects(
    () =>
      callService(BASE, "m/", {}, {
        ...http,
        signal: ac.signal,
        sleep: () => {
          ac.abort(reason);
          return Promise.resolve();
        },
      }),
    Error,
    "cancelled",
  );
  assertStrictEquals(err, reason);
  assertEquals(calls.length, 1);
});

Deno.test("hashJson is key-order independent", async () => {
  assertEquals(await hashJson({ a: 1, b: { c: 2, d: 3 } }), await hashJson({ b: { d: 3, c: 2 }, a: 1 }));
  const a = await hashJson({ a: 1 });
  const b = await hashJson({ a: 2 });
  assertEquals(a === b, false);
  // Undefined-valued keys are dropped, as JSON.stringify drops them.
  assertEquals(await hashJson({ a: 1, b: undefined }), a);
});

Deno.test("unrouted request fails loudly after exactly 1 call, with no retry", async () => {
  const reported: UnroutedRequestError[] = [];
  const { http, calls, sleeps, unrouted } = stubFetch(
    { "/m/": () => ({ response: {} }) },
    { onUnrouted: (e) => void reported.push(e) },
  );
  const err = await assertRejects(() => callService(BASE, "wrong/", {}, http), UnroutedRequestError);
  assertEquals(err.url, `${BASE}/wrong/?input_json=%7B%7D`);
  assertEquals([calls.length, sleeps], [1, []]);
  assertEquals(unrouted, [`${BASE}/wrong/?input_json=%7B%7D`]);
  assertStrictEquals(reported[0], err);
  // The stub's signal stays aborted: even a correct request now fails before it is sent.
  await assertRejects(() => callService(BASE, "m/", {}, http), UnroutedRequestError);
  assertEquals(calls.length, 1);
});

Deno.test("requests are GET with the extension's User-Agent", async () => {
  const { http, calls } = stubFetch({ "/m/": () => ({ response: {} }), "/a.jpg": () => new Response("x") });
  await callService(BASE, "m/", {}, http);
  await getBytes(`${BASE}/a.jpg`, http);
  for (const c of calls) {
    assertEquals([c.method, c.headers.get("user-agent")], ["GET", "@aaddrick/steam-store (swamp extension)"]);
  }
});

Deno.test("isRetryableStatus: 408, 429 and 5xx only", () => {
  assertEquals(
    [399, 400, 404, 405, 407, 408, 409, 428, 429, 430, 499, 500, 503, 599].map((s) => [s, isRetryableStatus(s)]),
    [
      [399, false],
      [400, false],
      [404, false],
      [405, false],
      [407, false],
      [408, true],
      [409, false],
      [428, false],
      [429, true],
      [430, false],
      [499, false],
      [500, true],
      [503, true],
      [599, true],
    ],
  );
});

Deno.test("HTTP 408 is retried", async () => {
  const { http, calls, sleeps } = stubFetch({ "/m/": [() => json({}, 408), () => ({ response: { ok: 1 } })] });
  assertEquals(await callService(BASE, "m/", {}, http), { ok: 1 });
  assertEquals([calls.length, sleeps], [2, [10_000]]);
});

Deno.test("5xx boundary: 500 is retried, 499 is not", async () => {
  const five = stubFetch({ "/m/": [() => json({}, 500), () => ({ response: { ok: 1 } })] });
  assertEquals(await callService(BASE, "m/", {}, five.http), { ok: 1 });
  assertEquals([five.calls.length, five.sleeps], [2, [10_000]]);

  const four = stubFetch({ "/m/": () => json({ e: 1 }, 499) });
  const err = await assertRejects(() => callService(BASE, "m/", {}, four.http), SteamHttpError);
  assertEquals([four.calls.length, four.sleeps, err.status, err.body], [1, [], 499, { e: 1 }]);
});

Deno.test("429 Retry-After shorter than the backoff does not shorten the wait", async () => {
  const { http, sleeps } = stubFetch({
    "/m/": [() => json({}, 429, { "retry-after": "5" }), () => ({ response: {} })],
  });
  await callService(BASE, "m/", {}, http);
  assertEquals(sleeps, [10_000]);
});

Deno.test("a request that exceeds timeoutMs is aborted and retried as a TimeoutError", async () => {
  const reasons: string[] = [];
  const { http, calls, sleeps } = stubFetch({ "/m/": [hang, () => ({ response: { ok: 1 } })] });
  const out = await callService(BASE, "m/", {}, {
    ...http,
    timeoutMs: 5,
    onRetry: ({ reason }) => void reasons.push(reason),
  });
  assertEquals(out, { ok: 1 });
  assertEquals([calls.length, sleeps], [2, [10_000]]);
  assertEquals(reasons.length, 1);
  assert(reasons[0].startsWith("TimeoutError: "), reasons[0]);
  assertEquals(calls[0].signal?.reason?.name, "TimeoutError");
});

Deno.test("a caller abort during a request stops retrying with the abort reason", async () => {
  const ac = new AbortController();
  const reason = new Error("cancelled");
  const { http, calls, sleeps } = stubFetch({
    "/m/": (call) => {
      ac.abort(reason);
      return hang(call);
    },
  });
  const err = await assertRejects(
    () => callService(BASE, "m/", {}, { ...http, signal: ac.signal }),
    Error,
    "cancelled",
  );
  assertStrictEquals(err, reason);
  assertEquals([calls.length, sleeps], [1, []]);
});

Deno.test("error messages truncate long URLs; SteamHttpError.url keeps the full URL", async () => {
  const input = { q: "x".repeat(300), tail: "TAILMARK" };
  const url = buildServiceUrl(BASE, "m/", input);
  const expected = `${url.slice(0, 200)}…`;

  const nf = stubFetch({ "/m/": () => json({}, 404) });
  const httpErr = await assertRejects(() => callService(BASE, "m/", input, nf.http), SteamHttpError);
  assertEquals(httpErr.message, `HTTP 404 from ${expected}`);
  assertEquals(httpErr.message.includes("TAILMARK"), false);
  assertEquals(httpErr.url, url);

  const down = stubFetch({ "/m/": () => json({}, 503) });
  const exhausted = await assertRejects(() => callService(BASE, "m/", input, down.http), SteamRetryExhaustedError);
  assertEquals(exhausted.message, `Failed after 6 attempts: ${expected} (last error: HTTP 503)`);
  assertEquals(exhausted.message.includes("TAILMARK"), false);
});

Deno.test("getBytes: 404 fails on the first attempt with status and body text", async () => {
  const url = `${BASE}/steam/apps/1/header.jpg`;
  const { http, calls, sleeps } = stubFetch({ "/header.jpg": () => new Response("no such asset", { status: 404 }) });
  const err = await assertRejects(() => getBytes(url, http), SteamHttpError);
  assertEquals([calls.length, sleeps, err.status, err.body, err.url], [1, [], 404, "no such asset", url]);
});

Deno.test("getBytes: 503 then 200 returns the bytes and content type", async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x7f]);
  const { http, calls, sleeps } = stubFetch({
    "/header.jpg": [
      () => new Response("busy", { status: 503 }),
      () => new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg" } }),
    ],
  });
  const out = await getBytes(`${BASE}/steam/apps/1/header.jpg`, http);
  assertEquals(out, { bytes, contentType: "image/jpeg" });
  assertEquals([calls.length, sleeps], [2, [10_000]]);
});

Deno.test('getJson: a JSON `null` body is retried with reason "unreachable" (pins current behavior)', async () => {
  // fetchJson treats an `accept` result of null as a transient failure, and getJson's
  // accept is the identity, so a literal `null` body is retried. The reason string
  // "unreachable" shows this path was not intended. Pinned, not endorsed.
  const reasons: string[] = [];
  const { http, calls, sleeps } = stubFetch({ "/j": [() => null, () => ({ a: 1 })] });
  const out = await getJson(`${BASE}/j`, { ...http, onRetry: ({ reason }) => void reasons.push(reason) });
  assertEquals(out, { a: 1 });
  assertEquals([calls.length, sleeps, reasons], [2, [10_000], ["unreachable"]]);
});
