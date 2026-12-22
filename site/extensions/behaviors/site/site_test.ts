import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  behavior,
  type Deps,
  doFetch,
  doForget,
  doTurn,
  isFresh,
  SiteBlockedError,
  type SiteResponse,
  sleep,
  ThrottleSchema,
} from "./site.ts";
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

Deno.test("a site that is down ends like one that blocks us: growing waits, then the cool-down", async () => {
  const down: Record<string, () => Response> = {
    "HTTP 500": () => new Response("", { status: 500 }),
    "HTTP 408": () => new Response("", { status: 408 }),
    "TypeError: refused": () => {
      throw new TypeError("refused");
    },
    "TimeoutError: Signal timed out.": () => {
      throw new DOMException("Signal timed out.", "TimeoutError");
    },
    "TypeError: cut short": () =>
      new Response(new ReadableStream({ start: (c) => c.error(new TypeError("cut short")) })),
  };
  for (const [why, answer] of Object.entries(down)) {
    const ctx = fakeCtx({ retryDelaysMs: [1000, 5000] });
    const f = deps([answer, answer, answer]);
    const err = await assertRejects(() => get(ctx, f), SiteBlockedError, `${why} after 3 tries`);
    assert(isSiteBlock(err.message), err.message);
    assertEquals(f.slept, [1000, 5000]);
    assertEquals(ctx.calls.map((c) => c.method), ["cool"]);
  }
});

Deno.test("another tool's request gets the same waits, then the same cool-down", async () => {
  const ctx = fakeCtx({ retryDelaysMs: [1000, 5000] });
  const f = deps([]);
  for (const retry of [0, 1, 2]) await doTurn({ note: "yt-dlp x", retry, why: "timed out" }, ctx, f.d);
  assertEquals(f.slept, [1000, 5000]);
  assertEquals(ctx.calls.length, 0);
  const err = await assertRejects(
    () => doTurn({ note: "yt-dlp x", retry: 3, why: "timed out" }, ctx, f.d),
    SiteBlockedError,
    "timed out after 3 tries: yt-dlp x",
  );
  assert(isSiteBlock(err.message), err.message);
  assertEquals(ctx.calls.map((c) => c.method), ["cool"]);
});

Deno.test("hosts outside the site are refused before any request", async () => {
  const ctx = fakeCtx({});
  const f = deps([]);
  await assertRejects(() => doFetch({ url: "https://other.test/", refresh: false }, ctx, f.d), Error, "not on this site");
  assertEquals(f.count(), 0);
});

// ---------- limits: bans, long waits, cancelling, redirects ----------

// How coil-music's callers recognise a block (`isSiteBlock` in its _lib/contract.ts).
const isSiteBlock = (message: string) =>
  /in state \\?"cooling\\?"|asked to slow down|cool-down|not a bot|try again later|lock[ _]timeout/i.test(message);

const status = (s: number, headers: Record<string, string> = {}) => () => new Response("", { status: s, headers });
const get = (ctx: ReturnType<typeof fakeCtx>, f: ReturnType<typeof deps>, path = "x") =>
  doFetch({ url: `https://site.test/${path}`, refresh: false }, ctx, f.d);

Deno.test("the third 403 in a row starts a cool-down and is an error callers recognise as a block", async () => {
  const ctx = fakeCtx({});
  const f = deps([403, 403, 403].map((s) => status(s)));
  await get(ctx, f, "1");
  await get(ctx, f, "2");
  assertEquals(ctx.calls.length, 0);
  const err = await assertRejects(() => get(ctx, f, "3"), SiteBlockedError);
  assert(isSiteBlock(err.message), err.message);
  assertEquals(ctx.calls.map((c) => c.method), ["cool"]);
  assertEquals(f.count(), 3);
});

Deno.test("a ban that outlasts the cool-down is a block from the first 403 after each reopen, until a success", async () => {
  const ctx = fakeCtx({ cooldownMs: 0 });
  ctx.runModel = async (o) => {
    ctx.calls.push(o);
    await behavior.methods.cool.execute(o.arguments as { reason: string }, ctx);
    return { ok: true, resources: [] };
  };
  const f = deps([403, 403, 403, 403, 403, 200, 403, 403].map((s) => status(s)));
  await get(ctx, f, "a");
  await get(ctx, f, "b");
  await assertRejects(() => get(ctx, f, "c"), SiteBlockedError);
  for (let cycle = 0; cycle < 2; cycle++) {
    await behavior.methods.reopen.execute({ force: false }, ctx);
    const err = await assertRejects(() => get(ctx, f, "a"), SiteBlockedError);
    assert(isSiteBlock(err.message), err.message);
  }
  await behavior.methods.reopen.execute({ force: false }, ctx);
  for (const path of ["a", "b", "c"]) await get(ctx, f, path); // over: one forbidden file is only that again
  assertEquals([ctx.calls.length, ctx.res.throttle.forbiddenInARow], [3, 2]);
});

Deno.test("a success between 403s starts the count again; a 404 does not", async () => {
  const ctx = fakeCtx({});
  const f = deps([403, 403, 200, 403, 404, 403].map((s) => status(s)));
  for (let i = 0; i < 6; i++) await get(ctx, f, String(i));
  assertEquals(ctx.calls.length, 0);
  assertEquals(ctx.res.throttle.forbiddenInARow, 2);
});

Deno.test("a throttle record from before the 403 count is still read", async () => {
  const ctx = fakeCtx({ minIntervalMs: 3000 });
  ctx.res.throttle = {
    lastRequestAt: "2026-12-20T00:00:00.000Z",
    lastStatus: 200,
    lastUrl: "https://site.test/old",
    cooldownUntil: null,
    reason: null,
  };
  assertEquals(ThrottleSchema.parse(ctx.res.throttle).forbiddenInARow, 0);
  const f = deps([status(403)]);
  await get(ctx, f);
  assertEquals(f.slept, [3000]);
  assertEquals(ctx.res.throttle.forbiddenInARow, 1);
});

Deno.test("a long Retry-After is not slept through: the site cools down at once, for at least that long", async () => {
  for (const s of [429, 503, 500]) {
    const ctx = fakeCtx({});
    const f = deps([status(s, { "retry-after": "7200" })]);
    const err = await assertRejects(() => get(ctx, f), SiteBlockedError);
    assert(isSiteBlock(err.message), err.message);
    assertEquals(f.slept, []);
    assertEquals((ctx.calls[0].arguments as { minMs: number }).minMs, 7200_000);
  }
});

Deno.test("cool lasts cooldownMs or the site's Retry-After, whichever is longer; a forced reopen clears the 403 count", async () => {
  for (const [minMs, wantMs] of [[0, 3600_000], [7200_000, 7200_000]]) {
    const ctx = fakeCtx({ cooldownMs: 3600_000 });
    ctx.res.throttle = { forbiddenInARow: 3 };
    const before = Date.now();
    await behavior.methods.cool.execute({ reason: "r", minMs }, ctx);
    const until = Date.parse(ctx.res.throttle.cooldownUntil as string);
    assert(until >= before + wantMs && until <= Date.now() + wantMs);
    await assertRejects(() => behavior.methods.reopen.execute({ force: false }, ctx), Error, "still cooling");
    await behavior.methods.reopen.execute({ force: true }, ctx);
    assertEquals([ctx.res.throttle.cooldownUntil, ctx.res.throttle.forbiddenInARow], [null, 0]);
  }
});

Deno.test("reopen is tried on a schedule, not once by a timer, so any cool-down length ends", () => {
  assert(!("timers" in behavior.lifecycle));
  assertEquals(behavior.lifecycle.triggers, [{ on: { schedule: "*/5 * * * *" }, in: ["cooling"], run: "reopen" }]);
});

Deno.test("an absurd Retry-After still gives a valid date", () => {
  assertEquals(parseRetryAfter("99999999999999999"), 365 * 24 * 3600_000);
});

Deno.test("cancelling the run ends a wait at once", async () => {
  const ac = new AbortController();
  const waiting = sleep(3600_000, ac.signal);
  ac.abort(new Error("cancelled"));
  await assertRejects(() => waiting, Error, "cancelled");
  await assertRejects(() => sleep(3600_000, ac.signal), Error, "cancelled");
});

Deno.test("cancelling the run ends a request, with no retry and no cool-down", async () => {
  const ac = new AbortController();
  const ctx = Object.assign(fakeCtx({}), { signal: ac.signal });
  const f = deps([]);
  let requests = 0;
  f.d.fetch = ((_url: string, init: RequestInit) => {
    requests++;
    return new Promise((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      ac.abort(new Error("cancelled"));
    });
  }) as typeof fetch;
  await assertRejects(() => get(ctx, f), Error, "cancelled");
  assertEquals([requests, f.slept.length, ctx.calls.length], [1, 0, 0]);
});

Deno.test("a redirect within the site is followed, paced like any request", async () => {
  const ctx = fakeCtx({ minIntervalMs: 3000 });
  const f = deps([status(302, { location: "https://www.site.test/b" }), () => new Response("ok")]);
  await get(ctx, f, "a");
  const r = ctx.res[`r-${await cacheKey("https://site.test/a")}`] as SiteResponse;
  assertEquals([r.status, r.url], [200, "https://site.test/a"]);
  assertEquals(f.slept, [3000]);
  assertEquals(ctx.res.throttle.lastUrl, "https://www.site.test/b");
});

Deno.test("a redirect off the site's hosts, or off the web, is refused before any request to it", async () => {
  for (const location of ["https://other.test/b", "//other.test/b", "file://site.test/etc/passwd"]) {
    const ctx = fakeCtx({});
    const f = deps([status(302, { location })]);
    await assertRejects(() => get(ctx, f), Error, "not on this site");
    assertEquals(f.count(), 1);
  }
});

Deno.test("a redirect loop ends", async () => {
  const ctx = fakeCtx({});
  const f = deps(Array.from({ length: 50 }, () => status(302, { location: "/x" })));
  await assertRejects(() => get(ctx, f), Error, "redirects");
  assertEquals(f.count(), 6);
});

Deno.test("forget deletes only the named copies, however the address is spelled", async () => {
  const ctx = fakeCtx({});
  const f = deps([() => new Response("a"), () => new Response("b"), () => new Response("c")]);
  await doFetch({ url: "https://site.test/x?a=1&b=2", refresh: false }, ctx, f.d);
  await doFetch({ url: "https://site.test/y", refresh: false }, ctx, f.d);
  const gone: string[] = [];
  const dataRepository = {
    delete: (type: string, id: string, name: string) => {
      gone.push(name);
      assertEquals([type, id], ["t", "i"]);
      delete ctx.res[name], delete ctx.files[name];
      return Promise.resolve();
    },
  };
  const c = { ...ctx, modelType: "t", modelId: "i", dataRepository };
  await doForget({ urls: ["https://SITE.test/x?b=2&a=1", "https://site.test/never"] }, c);
  const x = await cacheKey("https://site.test/x?a=1&b=2"), y = await cacheKey("https://site.test/y");
  assertEquals(gone, [`b-${x}`, `r-${x}`]);
  assertEquals([Object.keys(ctx.files), `r-${y}` in ctx.res, "throttle" in ctx.res], [[`b-${y}`], true, true]);
  await doFetch({ url: "https://site.test/x?a=1&b=2", refresh: false }, ctx, f.d); // asked again
  assertEquals(f.count(), 3);
});
