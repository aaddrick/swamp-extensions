/**
 * @aaddrick/site: one behavior per website, the single polite way to reach it.
 *
 * - One request at a time: swamp's per-behavior lock serializes calls to one
 *   site; different sites (different behaviors) run in parallel.
 * - Spacing across runs: a `throttle` resource records the last request; every
 *   request (fetch, retry or `turn`) waits `minIntervalMs` after it.
 * - Cache in swamp data: each response body is a `body` file (raw bytes, so
 *   JSON, HTML, MIDI and audio all work) beside a `response` record; text
 *   bodies are also returned inline. Queryable with `swamp data query`.
 * - Retries: 408, 429 and 5xx and network errors, honouring a Retry-After of
 *   up to 30 s, after the growing waits in `retryDelaysMs`. The method holds the
 *   site's lock while it waits (other callers give up at 60 s), so a longer
 *   Retry-After starts the cool-down at once.
 * - Cool-down: a site that is down is treated like one that blocks us. When the
 *   retries run out, whatever the reason, when Retry-After is long, or on the
 *   third 403 in a row (one file may be forbidden; a run of them is a ban),
 *   the site moves to the `cooling` lifecycle state; swamp then refuses `fetch`
 *   and `turn` until `reopen` succeeds, after `cooldownMs` or Retry-After,
 *   whichever is later. Under swamp serve a trigger tries `reopen` every five
 *   minutes: a lifecycle timer has a fixed delay and fires only once, so it
 *   can't follow a deadline that varies. If 403s led up to the cool-down, a
 *   scheduled reopen is on trial: until a success, the first 403 cools again,
 *   so a long ban isn't passed on to callers as failed files.
 * - Redirects: each hop is checked against `hosts` and paced like any request.
 * - Cancelling the run stops its waits and requests.
 * - `turn` paces a request made by another tool (e.g. yt-dlp) through the
 *   same clock and cool-down. When that tool got no answer, `turn` with
 *   `retry` 1, 2, ... gives it the same waits, then the same cool-down.
 * - `forget` deletes the cached copies of the addresses it is given, in any
 *   state: it makes no request.
 */
import { z } from "npm:zod@4";
import { cacheKey, normalizeUrl, sha256Hex } from "../../lib/cache_key.ts";
import { backoffMs, hostAllowed, isRedirect, isRetryable, isTextual, parseRetryAfter } from "../../lib/http.ts";

export const GlobalArgs = z.object({
  hosts: z.array(z.string().min(1)).min(1).describe("Hosts this site may request (subdomains included)"),
  minIntervalMs: z.number().int().min(0).default(3000).describe("Minimum gap between requests, across runs"),
  retryDelaysMs: z.array(z.number().int().min(0)).default([5000, 20000]).describe(
    "Waits before each retry, growing; its length is the number of retries",
  ),
  timeoutMs: z.number().int().positive().default(60000).describe("Per-request timeout"),
  cooldownMs: z.number().int().min(0).default(3600000).describe(
    "How long to stay cooling after a block, or when the site is down",
  ),
  maxAgeMs: z.number().int().min(0).default(0).describe("Default cache freshness; 0 = cached copies never expire"),
  textMaxBytes: z.number().int().min(0).default(2000000).describe("Largest text body returned inline"),
  userAgent: z.string().min(1).default("swamp-site/1.0 (personal tool)"),
  accept: z.string().min(1).default("*/*"),
});
export type GlobalArgs = z.infer<typeof GlobalArgs>;

export const ThrottleSchema = z.object({
  lastRequestAt: z.string().nullable(),
  lastStatus: z.number().nullable(),
  lastUrl: z.string().nullable(),
  cooldownUntil: z.string().nullable(),
  reason: z.string().nullable(),
  forbiddenInARow: z.number().int().default(0).describe("403s since the last success (a forced reopen clears it)"),
});
export type Throttle = z.infer<typeof ThrottleSchema>;

export const ResponseSchema = z.object({
  url: z.string(),
  normalizedUrl: z.string(),
  key: z.string(),
  status: z.number(),
  ok: z.boolean(),
  contentType: z.string().nullable(),
  bytes: z.number().int(),
  sha256: z.string().nullable(),
  fetchedAt: z.string(),
  fromCache: z.boolean(),
  bodyData: z.string().nullable().describe("Name of the `body` file data holding the raw bytes"),
  text: z.string().nullable().describe("The body as text, when textual and small enough"),
});
export type SiteResponse = z.infer<typeof ResponseSchema>;

const FetchArgs = z.object({
  url: z.string().url(),
  maxAgeMs: z.number().int().min(0).optional().describe("Override cache freshness for this call"),
  refresh: z.boolean().default(false).describe("Ignore any cached copy"),
});
type FetchArgs = z.infer<typeof FetchArgs>;

/** Longest Retry-After waited out inside a run; past it the site cools down instead. */
export const MAX_RETRY_AFTER_MS = 30_000;
/** This many 403s in a row are a ban, not a forbidden file. */
export const MAX_FORBIDDEN = 3;
const MAX_REDIRECTS = 5;

/** The site blocks us or is down, and is now cooling. Callers recognise it by the word "cool-down" in the message. */
export class SiteBlockedError extends Error {
  constructor(why: string) {
    super(`site blocked us or is down, cool-down started: ${why}`);
  }
}

export interface Deps {
  fetch: typeof fetch;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
}
/** Wait `ms`, or reject as soon as `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
const realDeps: Deps = {
  fetch: (...a) => fetch(...a),
  sleep,
  now: () => Date.now(),
};

// deno-lint-ignore no-explicit-any
type Ctx = any;

const emptyThrottle: Throttle = {
  lastRequestAt: null,
  lastStatus: null,
  lastUrl: null,
  cooldownUntil: null,
  reason: null,
  forbiddenInARow: 0,
};

async function readThrottle(ctx: Ctx): Promise<Throttle> {
  return { ...emptyThrottle, ...((await ctx.readResource?.("throttle")) ?? {}) } as Throttle;
}

/** Wait until `minIntervalMs` has passed since this site's last request. */
export async function waitTurn(ctx: Ctx, g: GlobalArgs, deps: Deps): Promise<Throttle> {
  const t = await readThrottle(ctx);
  if (t.lastRequestAt) {
    const wait = Date.parse(t.lastRequestAt) + g.minIntervalMs - deps.now();
    if (wait > 0) await deps.sleep(wait, ctx.signal);
  }
  return t;
}

/** Record a request. A success ends a run of 403s; other answers neither end it nor add to it. */
async function recordRequest(ctx: Ctx, t: Throttle, status: number | null, url: string | null, deps: Deps) {
  const ok = status !== null && status >= 200 && status < 300;
  return await ctx.writeResource("throttle", "throttle", {
    ...t,
    lastRequestAt: new Date(deps.now()).toISOString(),
    lastStatus: status,
    lastUrl: url,
    forbiddenInARow: status === 403 ? t.forbiddenInARow + 1 : ok ? 0 : t.forbiddenInARow,
  });
}

/** Whether a cached response may be served. */
export function isFresh(r: SiteResponse | null, maxAgeMs: number, now: number): boolean {
  if (!r || !r.ok || !r.bodyData) return false;
  return maxAgeMs <= 0 || now - Date.parse(r.fetchedAt) < maxAgeMs;
}

/**
 * GET `url`, following redirects by hand: the platform's own following would
 * leave the site's hosts unchecked. Every hop waits its turn and is recorded.
 * Returns the reason as a string on a network error or timeout, also one that
 * cuts the body short.
 */
async function request(
  url: string,
  ctx: Ctx,
  g: GlobalArgs,
  deps: Deps,
): Promise<{ res: Response; bytes: Uint8Array<ArrayBuffer> } | string> {
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const t = await waitTurn(ctx, g, deps);
    const timeout = AbortSignal.timeout(g.timeoutMs);
    let got: { res: Response; bytes: Uint8Array<ArrayBuffer> } | null = null;
    let failed = "";
    try {
      const res = await deps.fetch(url, {
        headers: { "User-Agent": g.userAgent, "Accept": g.accept },
        redirect: "manual",
        signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout,
      });
      got = { res, bytes: new Uint8Array(await res.arrayBuffer()) };
    } catch (err) {
      failed = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
    await recordRequest(ctx, t, got?.res.status ?? null, url, deps);
    if (!got) {
      ctx.signal?.throwIfAborted(); // cancelled, not a network error to retry
      return failed;
    }
    const { res } = got;
    const location = isRedirect(res.status) ? res.headers.get("location") : null;
    if (!location) return got;
    const next = new URL(location, url).href;
    if (!hostAllowed(next, g.hosts)) {
      throw new Error(`${url} redirects to ${next}, which is not on this site's hosts (${g.hosts.join(", ")})`);
    }
    url = next;
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects, last to ${url}`);
}

/** Move this site to `cooling`, for at least `minMs`, and throw SiteBlockedError. */
async function block(ctx: Ctx, reason: string, minMs = 0): Promise<never> {
  const r = await ctx.runModel({
    definition: ctx.definition.name,
    method: "cool",
    arguments: { reason, minMs },
  });
  if (!r.ok) throw new Error(`could not start the cool-down: ${r.error.message}`);
  throw new SiteBlockedError(reason);
}

/**
 * The fetch method's body. Returns the data handles written. Throws
 * SiteBlockedError (after moving the site to `cooling`) when the retries run
 * out, or the site asks for a long wait or keeps answering 403.
 */
export async function doFetch(args: FetchArgs, ctx: Ctx, deps: Deps = realDeps) {
  const g = GlobalArgs.parse(ctx.globalArgs ?? {});
  if (!hostAllowed(args.url, g.hosts)) {
    throw new Error(`${args.url} is not on this site's hosts (${g.hosts.join(", ")})`);
  }
  const key = await cacheKey(args.url);
  const cached = (await ctx.readResource?.(`r-${key}`)) as SiteResponse | null;
  if (!args.refresh && isFresh(cached, args.maxAgeMs ?? g.maxAgeMs, deps.now())) {
    const handle = await ctx.writeResource("response", `r-${key}`, { ...cached, fromCache: true });
    return [handle];
  }

  let lastReason = "";
  let retryAfter: number | undefined;
  for (let attempt = 0; attempt <= g.retryDelaysMs.length; attempt++) {
    const got = await request(args.url, ctx, g, deps);
    if (typeof got === "string") {
      lastReason = got;
      retryAfter = undefined;
      if (attempt < g.retryDelaysMs.length) await deps.sleep(backoffMs(attempt, g.retryDelaysMs), ctx.signal);
      continue;
    }

    const { res, bytes } = got;
    retryAfter = parseRetryAfter(res.headers.get("retry-after"), deps.now());
    if (!isRetryable(res.status)) {
      const contentType = res.headers.get("content-type");
      const handles = [];
      let bodyData: string | null = null;
      if (res.ok) {
        bodyData = `b-${key}`;
        handles.push(await ctx.createFileWriter("body", bodyData, contentType ? { contentType } : undefined)
          .writeAll(bytes));
      }
      const text = isTextual(contentType) && bytes.length <= g.textMaxBytes
        ? new TextDecoder().decode(bytes)
        : null;
      handles.push(
        await ctx.writeResource("response", `r-${key}`, {
          url: args.url,
          normalizedUrl: normalizeUrl(args.url),
          key,
          status: res.status,
          ok: res.ok,
          contentType,
          bytes: bytes.length,
          sha256: res.ok ? await sha256Hex(bytes) : null,
          fetchedAt: new Date(deps.now()).toISOString(),
          fromCache: false,
          bodyData,
          text,
        } satisfies SiteResponse),
      );
      const { forbiddenInARow } = await readThrottle(ctx);
      if (res.status === 403 && forbiddenInARow >= MAX_FORBIDDEN) {
        await block(ctx, `HTTP 403 ${forbiddenInARow} times in a row: ${args.url}`, retryAfter);
      }
      return handles;
    }

    lastReason = `HTTP ${res.status}`;
    if (retryAfter !== undefined && retryAfter > MAX_RETRY_AFTER_MS) {
      await block(ctx, `HTTP ${res.status}, Retry-After ${retryAfter / 1000} s: ${args.url}`, retryAfter);
    }
    if (attempt < g.retryDelaysMs.length) {
      await deps.sleep(backoffMs(attempt, g.retryDelaysMs, retryAfter), ctx.signal);
    }
  }

  return await block(ctx, `${lastReason} after ${g.retryDelaysMs.length + 1} tries: ${args.url}`, retryAfter);
}

type TurnArgs = { note: string; retry?: number; why?: string };

/** The turn method's body: a slot for another tool's request, or for its next retry. */
export async function doTurn(args: TurnArgs, ctx: Ctx, deps: Deps = realDeps) {
  const g = GlobalArgs.parse(ctx.globalArgs ?? {});
  const retry = args.retry ?? 0;
  if (retry > g.retryDelaysMs.length) await block(ctx, `${args.why ?? "no answer"} after ${retry} tries: ${args.note}`);
  if (retry > 0) await deps.sleep(g.retryDelaysMs[retry - 1], ctx.signal);
  const t = await waitTurn(ctx, g, deps);
  return [await recordRequest(ctx, t, null, args.note, deps)];
}

/** The forget method's body: the body goes first, so what broke off is found again by its response. */
export async function doForget(args: { urls: string[] }, ctx: Ctx) {
  let forgotten = 0;
  for (const url of new Set(args.urls)) {
    const key = await cacheKey(url);
    if (!(await ctx.readResource?.(`r-${key}`))) continue;
    for (const name of [`b-${key}`, `r-${key}`]) await ctx.dataRepository.delete(ctx.modelType, ctx.modelId, name);
    forgotten++;
  }
  ctx.logger?.info(`forgot ${forgotten} of ${args.urls.length} addresses`);
  return { dataHandles: [] };
}

export const behavior = {
  type: "@aaddrick/site",
  version: "2026.12.20.1",
  globalArguments: GlobalArgs,
  resources: {
    throttle: {
      description: "This site's last request and any cool-down",
      schema: ThrottleSchema,
      lifetime: "infinite",
      garbageCollection: 5,
      display: false,
    },
    response: {
      description: "One cached response: status, type, size, hash, and the body inline when it is text",
      schema: ResponseSchema,
      lifetime: "infinite",
      garbageCollection: 3,
    },
  },
  files: {
    body: {
      description: "A response body as raw bytes",
      contentType: "application/octet-stream",
      lifetime: "infinite",
      garbageCollection: 2,
    },
  },
  methods: {
    fetch: {
      description: "GET a URL on this site, from the cache when fresh, politely otherwise",
      arguments: FetchArgs,
      execute: async (args: FetchArgs, ctx: Ctx) => ({ dataHandles: await doFetch(args, ctx) }),
    },
    turn: {
      description: "Wait for this site's next slot and record a request made by another tool (e.g. yt-dlp)",
      arguments: z.object({
        note: z.string().default("external request"),
        retry: z.number().int().min(0).default(0).describe(
          "How many tries got no answer: waits retryDelaysMs first, or starts the cool-down when none are left",
        ),
        why: z.string().optional().describe("Why the last try got no answer"),
      }),
      execute: async (args: TurnArgs, ctx: Ctx) => ({ dataHandles: await doTurn(args, ctx) }),
    },
    forget: {
      description: "Delete the cached copies of these addresses; one that isn't cached is skipped",
      kind: "action",
      arguments: z.object({ urls: z.array(z.string().url()).min(1) }),
      execute: (args: { urls: string[] }, ctx: Ctx) => doForget(args, ctx),
    },
    cool: {
      description: "Start a cool-down: fetch and turn are refused until reopen",
      arguments: z.object({
        reason: z.string().min(1),
        minMs: z.number().min(0).default(0).describe("Cool for at least this long, when over cooldownMs (Retry-After)"),
      }),
      execute: async (args: { reason: string; minMs?: number }, ctx: Ctx) => {
        const g = GlobalArgs.parse(ctx.globalArgs ?? {});
        const t = await readThrottle(ctx);
        const handle = await ctx.writeResource("throttle", "throttle", {
          ...t,
          cooldownUntil: new Date(Date.now() + Math.max(g.cooldownMs, args.minMs ?? 0)).toISOString(),
          reason: args.reason,
        });
        return { dataHandles: [handle] };
      },
    },
    reopen: {
      description: "End the cool-down once it has run its course (force to end it early)",
      arguments: z.object({ force: z.boolean().default(false) }),
      execute: async (args: { force: boolean }, ctx: Ctx) => {
        const t = await readThrottle(ctx);
        if (!args.force && t.cooldownUntil && Date.parse(t.cooldownUntil) > Date.now()) {
          throw new Error(`still cooling until ${t.cooldownUntil} (${t.reason ?? "no reason"}); pass force=true`);
        }
        const handle = await ctx.writeResource("throttle", "throttle", {
          ...t,
          cooldownUntil: null,
          reason: null,
          // Time passing doesn't show a ban is over, only a success does: leave the count one short.
          forbiddenInARow: args.force ? 0 : Math.min(t.forbiddenInARow, MAX_FORBIDDEN - 1),
        });
        return { dataHandles: [handle] };
      },
    },
  },
  lifecycle: {
    states: ["open", "cooling"],
    initial: "open",
    transitions: {
      fetch: { from: ["open"] },
      turn: { from: ["open"] },
      forget: { from: "*" },
      cool: { from: ["open"], to: "cooling" },
      reopen: {
        from: ["cooling"],
        to: "open",
        requires: {
          when: "${{ args.force || !has(self.data.throttle.attributes) || " +
            "self.data.throttle.attributes.cooldownUntil == null || " +
            "timestamp(self.data.throttle.attributes.cooldownUntil) <= now() }}",
          message: "Still cooling down (the throttle data says until when, and why); pass force=true to end it early.",
        },
      },
    },
    triggers: [{ on: { schedule: "*/5 * * * *" }, in: ["cooling"], run: "reopen" }],
  },
};
