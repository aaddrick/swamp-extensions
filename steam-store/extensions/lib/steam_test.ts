import { assertEquals, assertInstanceOf, assertRejects, assertStringIncludes } from "@std/assert";
import { json, stubFetch } from "../../fixtures/helpers.ts";
import {
  buildQueryUrl,
  buildServiceUrl,
  callService,
  hashJson,
  parseRetryAfter,
  RETRY_DELAYS_MS,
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
  assertEquals(sleeps, [...RETRY_DELAYS_MS]);
  assertEquals(err.attempts, 6);
  assertStringIncludes(err.message, "HTTP 503");
});

Deno.test("transient failures then success return the unwrapped response", async () => {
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
  assertEquals(await callService(BASE, "m/", {}, http), { ok: 1 });
  assertEquals(calls.length, 4);
  assertEquals(sleeps, [10_000, 20_000, 30_000]);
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
});

Deno.test("an aborted signal stops retrying", async () => {
  const ac = new AbortController();
  const { http, calls } = stubFetch({ "/m/": () => json({}, 500) });
  const err = await assertRejects(() =>
    callService(BASE, "m/", {}, {
      ...http,
      signal: ac.signal,
      sleep: () => {
        ac.abort(new Error("cancelled"));
        return Promise.resolve();
      },
    })
  );
  assertInstanceOf(err, Error);
  assertEquals(calls.length, 1);
});

Deno.test("hashJson is key-order independent", async () => {
  assertEquals(await hashJson({ a: 1, b: { c: 2, d: 3 } }), await hashJson({ b: { d: 3, c: 2 }, a: 1 }));
  const a = await hashJson({ a: 1 });
  const b = await hashJson({ a: 2 });
  assertEquals(a === b, false);
});
