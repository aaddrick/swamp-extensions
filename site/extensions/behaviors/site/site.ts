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
 * - Retries: 408, 429 and 5xx and network errors, honouring Retry-After.
 * - Cool-down: when retries run out on 429/503 the site moves to the
 *   `cooling` lifecycle state; swamp then refuses `fetch` and `turn` until
 *   `reopen` succeeds (after `cooldownMs`; a timer runs it under swamp serve).
 * - `turn` paces a request made by another tool (e.g. yt-dlp) through the
 *   same clock and cool-down.
 */
import { z } from "npm:zod@4";
import { cacheKey, normalizeUrl, sha256Hex } from "../../lib/cache_key.ts";
import { backoffMs, hostAllowed, isRetryable, isSlowDown, isTextual, parseRetryAfter } from "../../lib/http.ts";

export const GlobalArgs = z.object({
  hosts: z.array(z.string().min(1)).min(1).describe("Hosts this site may request (subdomains included)"),
  minIntervalMs: z.number().int().min(0).default(3000).describe("Minimum gap between requests, across runs"),
  retryDelaysMs: z.array(z.number().int().min(0)).default([5000, 20000]).describe(
    "Backoff before each retry; its length is the number of retries",
  ),
  timeoutMs: z.number().int().positive().default(60000).describe("Per-request timeout"),
  cooldownMs: z.number().int().min(0).default(3600000).describe("How long to stay cooling after a block"),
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

export class SiteBlockedError extends Error {
  constructor(public status: number, url: string) {
    super(`site asked to slow down (HTTP ${status}) and retries ran out: ${url}`);
  }
}

export interface Deps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}
const realDeps: Deps = {
  fetch: (...a) => fetch(...a),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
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
};

async function readThrottle(ctx: Ctx): Promise<Throttle> {
  return { ...emptyThrottle, ...((await ctx.readResource?.("throttle")) ?? {}) } as Throttle;
}

/** Wait until `minIntervalMs` has passed since this site's last request. */
export async function waitTurn(ctx: Ctx, g: GlobalArgs, deps: Deps): Promise<Throttle> {
  const t = await readThrottle(ctx);
  if (t.lastRequestAt) {
    const wait = Date.parse(t.lastRequestAt) + g.minIntervalMs - deps.now();
    if (wait > 0) await deps.sleep(wait);
  }
  return t;
}

async function recordRequest(ctx: Ctx, t: Throttle, status: number | null, url: string | null, deps: Deps) {
  return await ctx.writeResource("throttle", "throttle", {
    ...t,
    lastRequestAt: new Date(deps.now()).toISOString(),
    lastStatus: status,
    lastUrl: url,
  });
}

/** Whether a cached response may be served. */
export function isFresh(r: SiteResponse | null, maxAgeMs: number, now: number): boolean {
  if (!r || !r.ok || !r.bodyData) return false;
  return maxAgeMs <= 0 || now - Date.parse(r.fetchedAt) < maxAgeMs;
}

/**
 * The fetch method's body. Returns the data handles written. Throws
 * SiteBlockedError (after moving the site to `cooling`) when the site keeps
 * asking us to slow down.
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

  let lastStatus = 0;
  let lastReason = "";
  for (let attempt = 0; attempt <= g.retryDelaysMs.length; attempt++) {
    const t = await waitTurn(ctx, g, deps);
    let res: Response | null = null;
    try {
      res = await deps.fetch(args.url, {
        headers: { "User-Agent": g.userAgent, "Accept": g.accept },
        signal: AbortSignal.timeout(g.timeoutMs),
      });
    } catch (err) {
      lastReason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    }
    await recordRequest(ctx, t, res?.status ?? null, args.url, deps);

    if (res && !isRetryable(res.status)) {
      const bytes = new Uint8Array(await res.arrayBuffer());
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
      return handles;
    }

    let retryAfter: number | undefined;
    if (res) {
      lastStatus = res.status;
      lastReason = `HTTP ${res.status}`;
      retryAfter = parseRetryAfter(res.headers.get("retry-after"), deps.now());
      await res.body?.cancel();
    }
    if (attempt < g.retryDelaysMs.length) await deps.sleep(backoffMs(attempt, g.retryDelaysMs, retryAfter));
  }

  if (isSlowDown(lastStatus)) {
    const r = await ctx.runModel({
      definition: ctx.definition.name,
      method: "cool",
      arguments: { reason: `${lastReason} after ${g.retryDelaysMs.length + 1} tries: ${args.url}` },
    });
    if (!r.ok) throw new Error(`could not start the cool-down: ${r.error.message}`);
    throw new SiteBlockedError(lastStatus, args.url);
  }
  throw new Error(`gave up after ${g.retryDelaysMs.length + 1} tries (${lastReason}): ${args.url}`);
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
      arguments: z.object({ note: z.string().default("external request") }),
      execute: async (args: { note: string }, ctx: Ctx) => {
        const g = GlobalArgs.parse(ctx.globalArgs ?? {});
        const t = await waitTurn(ctx, g, realDeps);
        return { dataHandles: [await recordRequest(ctx, t, null, args.note, realDeps)] };
      },
    },
    cool: {
      description: "Start a cool-down: fetch and turn are refused until reopen",
      arguments: z.object({ reason: z.string().min(1) }),
      execute: async (args: { reason: string }, ctx: Ctx) => {
        const g = GlobalArgs.parse(ctx.globalArgs ?? {});
        const t = await readThrottle(ctx);
        const handle = await ctx.writeResource("throttle", "throttle", {
          ...t,
          cooldownUntil: new Date(Date.now() + g.cooldownMs).toISOString(),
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
        const handle = await ctx.writeResource("throttle", "throttle", { ...t, cooldownUntil: null, reason: null });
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
      cool: { from: ["open"], to: "cooling" },
      reopen: { from: ["cooling"], to: "open" },
    },
    timers: [{ in: "cooling", after: "1h", run: "reopen" }],
  },
};
