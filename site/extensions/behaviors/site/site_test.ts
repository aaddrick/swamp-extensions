import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type Deps, doFetch, isFresh, SiteBlockedError, type SiteResponse } from "./site.ts";
import { cacheKey, normalizeUrl } from "../../lib/cache_key.ts";
import { backoffMs, hostAllowed, isRetryable, isTextual, parseRetryAfter } from "../../lib/http.ts";

// ---------- pure helpers ----------

Deno.test("normalizeUrl ignores param order, case, default port and fragment", () => {
  assertEquals(
    normalizeUrl("HTTPS://Example.COM:443/a?b=2&a=1#x"),
    normalizeUrl("https://example.com/a?a=1&b=2"),
  );
});

Deno.test("cacheKey is stable and data-name safe", async () => {
  const a = await cacheKey("https://bitmidi.com/api/midi/search?q=Bad%20Romance");
  assertEquals(a, await cacheKey("https://bitmidi.com/api/midi/search?q=Bad+Romance"));
  assert(/^[a-zA-Z0-9-]+$/.test(a));
});

Deno.test("parseRetryAfter reads seconds and HTTP dates", () => {
  assertEquals(parseRetryAfter("7"), 7000);
  const now = Date.parse("2026-12-20T00:00:00Z");
  assertEquals(parseRetryAfter("Sun, 20 Dec 2026 00:00:30 GMT", now), 30000);
  assertEquals(parseRetryAfter("soon"), undefined);
  assertEquals(parseRetryAfter(null), undefined);
});

Deno.test("retry, text and host rules", () => {
  assert(isRetryable(429) && isRetryable(503) && isRetryable(500) && isRetryable(408));
  assert(!isRetryable(404) && !isRetryable(403) && !isRetryable(200));
  assert(isTextual("application/json; charset=utf-8") && isTextual("text/html"));
  assert(!isTextual("audio/midi") && !isTextual(null));
  assert(hostAllowed("https://www.bitmidi.com/x", ["bitmidi.com"]));
  assert(!hostAllowed("https://evilbitmidi.com/x", ["bitmidi.com"]));
  assertEquals(backoffMs(0, [5000, 20000]), 5000);
  assertEquals(backoffMs(1, [5000, 20000], 60000), 60000);
});

Deno.test("isFresh: never-expire, expiry, and failed responses", () => {
  const r = { ok: true, bodyData: "b-x", fetchedAt: "2026-12-20T00:00:00Z" } as SiteResponse;
  const t = Date.parse("2026-12-20T01:00:00Z");
  assert(isFresh(r, 0, t));
  assert(isFresh(r, 2 * 3600_000, t));
  assert(!isFresh(r, 1800_000, t));
  assert(!isFresh({ ...r, ok: false }, 0, t));
  assert(!isFresh(null, 0, t));
});

// ---------- doFetch with a fake context ----------

function fakeCtx(globalArgs: Record<string, unknown>) {
  const res: Record<string, Record<string, unknown>> = {};
  const files: Record<string, Uint8Array> = {};
  const calls: Array<Record<string, unknown>> = [];
  return {
    res,
    files,
    calls,
    globalArgs: { hosts: ["site.test"], minIntervalMs: 0, retryDelaysMs: [1, 1], ...globalArgs },
    definition: { name: "site-test" },
    readResource: (n: string) => Promise.resolve(res[n] ?? null),
    writeResource: (_s: string, n: string, d: Record<string, unknown>) => {
      res[n] = d;
      return Promise.resolve({ name: n });
    },
    createFileWriter: (_s: string, n: string) => ({
      writeAll: (b: Uint8Array) => {
        files[n] = b;
        return Promise.resolve({ name: n });
      },
    }),
    runModel: (o: Record<string, unknown>) => {
      calls.push(o);
      return Promise.resolve({ ok: true, resources: [] });
    },
  };
}

function deps(responses: Array<() => Response>, clock = { t: Date.parse("2026-12-20T00:00:00Z") }) {
  const slept: number[] = [];
  let n = 0;
  const d: Deps = {
    fetch: (() => {
      n++;
      return Promise.resolve(responses.shift()!());
    }) as typeof fetch,
    sleep: (ms) => {
      slept.push(ms);
      clock.t += ms;
      return Promise.resolve();
    },
    now: () => clock.t,
  };
  return { d, slept, count: () => n, clock };
}

Deno.test("fetch stores raw bytes and inline text, then serves the cache without a request", async () => {
  const ctx = fakeCtx({});
  const f = deps([() => new Response('{"a":1}', { headers: { "content-type": "application/json" } })]);
  await doFetch({ url: "https://site.test/x?q=1", refresh: false }, ctx, f.d);
  const key = await cacheKey("https://site.test/x?q=1");
  const r = ctx.res[`r-${key}`] as SiteResponse;
  assertEquals([r.status, r.ok, r.text, r.fromCache, r.bodyData], [200, true, '{"a":1}', false, `b-${key}`]);
  assertEquals(new TextDecoder().decode(ctx.files[`b-${key}`]), '{"a":1}');
  await doFetch({ url: "https://site.test/x?q=1", refresh: false }, ctx, f.d);
  assertEquals(f.count(), 1);
  assertEquals((ctx.res[`r-${key}`] as SiteResponse).fromCache, true);
});

Deno.test("binary bodies are kept byte for byte and not returned as text", async () => {
  const ctx = fakeCtx({});
  const midi = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0xff, 0xfe, 0x80]);
  const f = deps([() => new Response(midi, { headers: { "content-type": "audio/midi" } })]);
  await doFetch({ url: "https://site.test/a.mid", refresh: false }, ctx, f.d);
  const key = await cacheKey("https://site.test/a.mid");
  assertEquals(ctx.files[`b-${key}`], midi);
  assertEquals((ctx.res[`r-${key}`] as SiteResponse).text, null);
});

Deno.test("requests are spaced by minIntervalMs, including across calls", async () => {
  const ctx = fakeCtx({ minIntervalMs: 3000 });
  const f = deps([() => new Response("a"), () => new Response("b")]);
  await doFetch({ url: "https://site.test/1", refresh: false }, ctx, f.d);
  await doFetch({ url: "https://site.test/2", refresh: false }, ctx, f.d);
  assertEquals(f.slept, [3000]);
});

Deno.test("a 404 is recorded but not cached as a body, and not retried", async () => {
  const ctx = fakeCtx({});
  const f = deps([() => new Response("nope", { status: 404, headers: { "content-type": "text/plain" } })]);
  await doFetch({ url: "https://site.test/missing", refresh: false }, ctx, f.d);
  const key = await cacheKey("https://site.test/missing");
  const r = ctx.res[`r-${key}`] as SiteResponse;
  assertEquals([r.status, r.ok, r.bodyData], [404, false, null]);
  assertEquals(f.count(), 1);
});

Deno.test("429 then 200: retries after the larger of backoff and Retry-After", async () => {
  const ctx = fakeCtx({ retryDelaysMs: [1000] });
  const f = deps([
    () => new Response("", { status: 429, headers: { "retry-after": "9" } }),
    () => new Response("ok"),
  ]);
  await doFetch({ url: "https://site.test/r", refresh: false }, ctx, f.d);
  assertEquals(f.slept, [9000]);
  assertEquals(ctx.calls.length, 0);
});

Deno.test("429 until retries run out: calls cool on itself and throws SiteBlockedError", async () => {
  const ctx = fakeCtx({ retryDelaysMs: [1, 1] });
  const f = deps([429, 429, 429].map((s) => () => new Response("", { status: s })));
  await assertRejects(() => doFetch({ url: "https://site.test/r", refresh: false }, ctx, f.d), SiteBlockedError);
  assertEquals(f.count(), 3);
  assertEquals(ctx.calls.length, 1);
  assertEquals([ctx.calls[0].definition, ctx.calls[0].method], ["site-test", "cool"]);
});

Deno.test("500 until retries run out: gives up without a cool-down", async () => {
  const ctx = fakeCtx({ retryDelaysMs: [1] });
  const f = deps([500, 500].map((s) => () => new Response("", { status: s })));
  await assertRejects(() => doFetch({ url: "https://site.test/r", refresh: false }, ctx, f.d), Error, "gave up");
  assertEquals(ctx.calls.length, 0);
});

Deno.test("hosts outside the site are refused before any request", async () => {
  const ctx = fakeCtx({});
  const f = deps([]);
  await assertRejects(() => doFetch({ url: "https://other.test/", refresh: false }, ctx, f.d), Error, "not on this site");
  assertEquals(f.count(), 0);
});
