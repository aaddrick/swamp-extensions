/**
 * Minimal GET client for the Steam Web API and storefront.
 *
 * - Steam service methods are GET-only (POST returns 405) and take one
 *   `input_json` query parameter holding URL-encoded JSON.
 * - Service payloads are wrapped in `{"response": {...}}`; {@link callService}
 *   unwraps it.
 * - Transient failures (network errors, timeouts, HTTP 408/429/5xx, unparseable
 *   bodies, a missing `.response`) are retried: one attempt plus 5 retries,
 *   waiting 10, 20, 30, 40 and 50 s between them, or longer when a
 *   `Retry-After` header asks for more. Other HTTP errors (400, 403, 404,
 *   405, ...) fail immediately with the parsed body attached.
 *
 * The `fetch`, `sleep`, clock and base URLs are injectable so tests never
 * touch the network or wait for real time.
 *
 * @module
 */

/** Default host for Steam Web API service methods. */
export const API_BASE = "https://api.steampowered.com";
/** Default host for storefront endpoints such as `appdetails`. */
export const STORE_BASE = "https://store.steampowered.com";
/** Default CDN prefix for store-item assets (the only asset route verified live). */
export const CDN_BASE = "https://shared.akamai.steamstatic.com/store_item_assets/";

/** Delays between attempts, in ms: one attempt plus `RETRY_DELAYS_MS.length` retries. */
export const RETRY_DELAYS_MS: readonly number[] = Object.freeze([10_000, 20_000, 30_000, 40_000, 50_000]);
/** Per-request timeout. */
export const REQUEST_TIMEOUT_MS = 120_000;

const USER_AGENT = "@aaddrick/steam-store (swamp extension)";

/** Test seams and tuning for the client. Production code passes nothing. */
export interface HttpOptions {
  /** Replacement for `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Replacement for the backoff wait. Receives the delay in ms. */
  sleep?: (ms: number) => Promise<void>;
  /** Delays between attempts (ms). Defaults to {@link RETRY_DELAYS_MS}. */
  retryDelaysMs?: readonly number[];
  /** Per-request timeout (ms). Defaults to {@link REQUEST_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Cancels in-flight requests and backoff waits. */
  signal?: AbortSignal;
  /** Clock used to resolve an HTTP-date `Retry-After`. Defaults to `Date.now`. */
  now?: () => number;
  /** Called before each retry with a human-readable reason. */
  onRetry?: (info: { attempt: number; delayMs: number; reason: string; url: string }) => void;
}

/** An HTTP response with a non-retryable status. Carries the parsed body when it was JSON. */
export class SteamHttpError extends Error {
  /** HTTP status code. */
  readonly status: number;
  /** Parsed JSON body, or the raw text, or `null`. */
  readonly body: unknown;
  /** Request URL. */
  readonly url: string;
  /** Create an error for a failed request. */
  constructor(url: string, status: number, body: unknown) {
    super(`HTTP ${status} from ${redactUrl(url)}`);
    this.name = "SteamHttpError";
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

/** Every attempt failed with a retryable error. */
export class SteamRetryExhaustedError extends Error {
  /** Number of attempts made. */
  readonly attempts: number;
  /** Request URL (full; the message carries a truncated copy). */
  readonly url: string;
  /** Create an error after the last attempt. */
  constructor(url: string, attempts: number, lastReason: string) {
    super(`Failed after ${attempts} attempts: ${redactUrl(url)} (last error: ${lastReason})`);
    this.name = "SteamRetryExhaustedError";
    this.attempts = attempts;
    this.url = url;
  }
}

/** A Steam-level failure reported in an HTTP 200/404 body (an EResult other than OK). */
export class SteamResultError extends Error {
  /** The EResult code. */
  readonly result: number;
  /** Create an error for an EResult failure. */
  constructor(message: string, result: number) {
    super(message);
    this.name = "SteamResultError";
    this.result = result;
  }
}

/** Shorten `input_json` in messages so logs stay readable. */
function redactUrl(url: string): string {
  return url.length > 200 ? `${url.slice(0, 200)}…` : url;
}

/** Whether an HTTP status is worth retrying. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Wait `ms`, rejecting early if `signal` aborts. */
export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Build `{base}/{path}?input_json=...` for a service method. */
export function buildServiceUrl(base: string, path: string, input: unknown): string {
  const url = new URL(path.replace(/^\/+/, ""), base.endsWith("/") ? base : `${base}/`);
  url.searchParams.set("input_json", JSON.stringify(input));
  return url.toString();
}

/** Build `{base}/{path}?k=v...`, skipping undefined values. */
export function buildQueryUrl(
  base: string,
  path: string,
  params: Record<string, string | number | boolean | undefined>,
): string {
  const url = new URL(path.replace(/^\/+/, ""), base.endsWith("/") ? base : `${base}/`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }
  return url.toString();
}

type Attempt<T> = { ok: true; value: T } | { ok: false; reason: string; retryAfterMs?: number };

/** Parse a `Retry-After` header (seconds or HTTP date) into ms, or `undefined`. */
export function parseRetryAfter(header: string | null, now: number = Date.now()): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/**
 * Run `attempt` with the retry policy. `attempt` returns a retryable failure
 * as `{ok: false}` and throws for anything that must not be retried.
 */
async function withRetries<T>(
  url: string,
  opts: HttpOptions,
  attempt: (signal: AbortSignal) => Promise<Attempt<T>>,
): Promise<T> {
  const delays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms: number) => defaultSleep(ms, opts.signal));
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let lastReason = "no attempt made";
  for (let i = 0; i <= delays.length; i++) {
    opts.signal?.throwIfAborted();
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (opts.signal) signals.push(opts.signal);
    let result: Attempt<T>;
    try {
      result = await attempt(AbortSignal.any(signals));
    } catch (err) {
      if (err instanceof SteamHttpError || err instanceof SteamResultError) throw err;
      if (opts.signal?.aborted) throw err;
      result = { ok: false, reason: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
    }
    if (result.ok) return result.value;
    lastReason = result.reason;
    if (i < delays.length) {
      // Honour Retry-After when it asks for longer than our own backoff.
      const delayMs = Math.max(delays[i], result.retryAfterMs ?? 0);
      opts.onRetry?.({ attempt: i + 1, delayMs, reason: lastReason, url });
      await sleep(delayMs);
    }
  }
  throw new SteamRetryExhaustedError(url, delays.length + 1, lastReason);
}

async function readBody(res: Response): Promise<{ text: string; json: unknown; parsed: boolean }> {
  const text = await res.text();
  try {
    return { text, json: JSON.parse(text), parsed: true };
  } catch {
    return { text, json: null, parsed: false };
  }
}

/**
 * GET a URL and parse JSON, with retries. `accept` maps the parsed body to
 * the result, or returns `null` to mark the body a transient failure.
 * Non-retryable statuses throw {@link SteamHttpError} immediately.
 */
function fetchJson<T>(
  url: string,
  opts: HttpOptions,
  accept: (json: unknown) => T | null,
  rejectReason: string,
): Promise<T> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  return withRetries(url, opts, async (signal) => {
    const res = await doFetch(url, { method: "GET", headers: { "User-Agent": USER_AGENT }, signal });
    const body = await readBody(res);
    if (res.status !== 200) {
      if (isRetryableStatus(res.status)) {
        return {
          ok: false,
          reason: `HTTP ${res.status}`,
          retryAfterMs: parseRetryAfter(res.headers.get("retry-after"), (opts.now ?? Date.now)()),
        };
      }
      throw new SteamHttpError(url, res.status, body.parsed ? body.json : body.text);
    }
    if (!body.parsed) return { ok: false, reason: "response body is not JSON" };
    const value = accept(body.json);
    return value === null ? { ok: false, reason: rejectReason } : { ok: true, value };
  });
}

/** GET a URL and return its parsed JSON body (no `.response` unwrapping). */
export function getJson(url: string, opts: HttpOptions = {}): Promise<unknown> {
  return fetchJson(url, opts, (json) => json, "unreachable");
}

/**
 * GET a service method and return the unwrapped `.response` object. A body
 * without an object `.response` counts as a transient failure.
 */
export function callService(
  base: string,
  path: string,
  input: unknown,
  opts: HttpOptions = {},
): Promise<Record<string, unknown>> {
  return callServiceUrl(buildServiceUrl(base, path, input), opts);
}

/** Like {@link callService} for a fully built URL (plain query parameters). */
export function callServiceUrl(url: string, opts: HttpOptions = {}): Promise<Record<string, unknown>> {
  return fetchJson(url, opts, unwrapResponse, "body has no `response` object");
}

/** Return `body.response` when it is a plain object, else `null`. */
export function unwrapResponse(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const r = (body as Record<string, unknown>).response;
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  return r as Record<string, unknown>;
}

/** GET binary content (CDN assets), with retries. Returns the bytes and content type. */
export function getBytes(
  url: string,
  opts: HttpOptions = {},
): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  return withRetries(url, opts, async (signal) => {
    const res = await doFetch(url, { method: "GET", headers: { "User-Agent": USER_AGENT }, signal });
    if (res.status !== 200) {
      const text = await res.text().catch(() => "");
      if (isRetryableStatus(res.status)) {
        return {
          ok: false,
          reason: `HTTP ${res.status}`,
          retryAfterMs: parseRetryAfter(res.headers.get("retry-after"), (opts.now ?? Date.now)()),
        };
      }
      throw new SteamHttpError(url, res.status, text);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { ok: true, value: { bytes, contentType: res.headers.get("content-type") } };
  });
}

/** Stable SHA-256 hex of a JSON value with sorted object keys. */
export async function hashJson(value: unknown): Promise<string> {
  const data = new TextEncoder().encode(stableStringify(value));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** JSON.stringify with recursively sorted object keys. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
