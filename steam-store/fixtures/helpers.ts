/**
 * Test helpers: fixture loading, a routing fetch stub, and a test context with
 * the cross-behavior seams `createModelTestContext` does not provide.
 *
 * `createModelTestContext` (swamp-testing 0.20261030.68) stubs
 * `readModelData` as always-empty and has no `deleteResource`. The context is
 * a plain object, so tests assign both onto it; production code is unchanged.
 *
 * @module
 */
import { createModelTestContext } from "@swamp-club/swamp-testing";
import type { HttpOptions } from "../extensions/lib/steam.ts";

const FIXTURES = new URL("./", import.meta.url);

/** Read a fixture file as parsed JSON. */
export function fixture<T = Record<string, unknown>>(name: string): T {
  return JSON.parse(Deno.readTextFileSync(new URL(name, FIXTURES)));
}

/** A fixture's `.response` object. */
export function fixtureResponse<T = Record<string, unknown>>(name: string): T {
  return (fixture<{ response: T }>(name)).response;
}

/** A recorded request. */
export interface Call {
  url: URL;
  inputJson: Record<string, unknown> | null;
  /** HTTP method from `init` (defaults to GET, as `fetch` does). */
  method: string;
  /** Request headers from `init`. */
  headers: Headers;
  /** The signal the client passed (its timeout combined with any caller signal). */
  signal: AbortSignal | undefined;
}

/**
 * A handler answers one request: a JSON body (status 200), or a full Response,
 * or a promise of either.
 */
export type Handler = (call: Call) => unknown | Response;

/** JSON response helper. */
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/**
 * A handler that never answers: it settles only when the request's signal
 * aborts, rejecting with the signal's reason (as real `fetch` does). Use it to
 * test per-request timeouts and caller cancellation.
 */
export const hang: Handler = (call) =>
  new Promise((_, reject) => {
    const signal = call.signal;
    if (!signal) return reject(new Error("hang: request has no signal, it would never settle"));
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

/**
 * A request matched no route. The stub aborts its own signal with this error,
 * so the client's retry loop rethrows it instead of retrying it as a transient
 * network error.
 */
export class UnroutedRequestError extends Error {
  /** The unmatched URL. */
  readonly url: string;
  /** Create an error for an unmatched URL. */
  constructor(url: string) {
    super(`unrouted request: ${url}`);
    this.name = "UnroutedRequestError";
    this.url = url;
  }
}

/** Options for {@link stubFetch}. */
export interface StubOptions {
  /**
   * Called for every unrouted request. The default leaves an unhandled
   * rejection, which makes Deno fail the test module even when the code under
   * test (or an untyped `assertRejects`) swallows the error. Override only in
   * a test that exercises unrouted requests on purpose.
   */
  onUnrouted?: (err: UnroutedRequestError) => void;
}

function failModule(err: UnroutedRequestError): void {
  // Deliberately unhandled: Deno reports it as an uncaught error and fails the run.
  Promise.reject(err);
}

/**
 * A fetch stub that routes by URL pathname suffix (or href prefix).
 *
 * An unmatched request can never pass silently: it is recorded in `unrouted`,
 * it aborts the stub's `http.signal` (so the client rethrows the
 * {@link UnroutedRequestError} after one call instead of retrying it, and any
 * later request fails before it is sent), and by default it also fails the
 * test module (see {@link StubOptions.onUnrouted}).
 */
export function stubFetch(
  routes: Record<string, Handler | Handler[]>,
  opts: StubOptions = {},
): { http: HttpOptions; calls: Call[]; sleeps: number[]; unrouted: string[] } {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const unrouted: string[] = [];
  const controller = new AbortController();
  const onUnrouted = opts.onUnrouted ?? failModule;
  const queues = new Map<string, Handler[]>();
  for (const [k, v] of Object.entries(routes)) queues.set(k, Array.isArray(v) ? [...v] : [v]);
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const raw = url.searchParams.get("input_json");
    const call: Call = {
      url,
      inputJson: raw ? JSON.parse(raw) : null,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers),
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const key = [...queues.keys()].find((k) => url.pathname.endsWith(k) || url.href.startsWith(k));
    if (!key) {
      const err = new UnroutedRequestError(url.href);
      unrouted.push(url.href);
      controller.abort(err);
      onUnrouted(err);
      return Promise.reject(err);
    }
    const q = queues.get(key)!;
    // A list of handlers is consumed in order; the last one repeats.
    const handler = q.length > 1 ? q.shift()! : q[0];
    try {
      return Promise.resolve(handler(call)).then((out) => (out instanceof Response ? out : json(out)));
    } catch (err) {
      return Promise.reject(err);
    }
  };
  return {
    http: {
      fetch: fetch as typeof globalThis.fetch,
      sleep: (ms) => (sleeps.push(ms), Promise.resolve()),
      signal: controller.signal,
    },
    calls,
    sleeps,
    unrouted,
  };
}

/** A data record as `readModelData` returns it. */
export interface Rec {
  name: string;
  specName: string;
  attributes: Record<string, unknown>;
}

/** Build a test context, plus `readModelData` records by behavior name and a `deleteResource` recorder. */
export function testContext<G extends object>(opts: {
  globalArgs: G;
  storedResources?: Record<string, Record<string, unknown>>;
  modelData?: Record<string, Rec[]>;
}) {
  const result = createModelTestContext({ globalArgs: opts.globalArgs, storedResources: opts.storedResources });
  const deleted: string[] = [];
  // deno-lint-ignore no-explicit-any
  const ctx = result.context as any as Omit<typeof result.context, "readModelData"> & {
    deleteResource: (name: string) => Promise<void>;
    readModelData: (name: string, spec?: string) => Promise<Rec[]>;
  };
  ctx.deleteResource = (name: string) => {
    deleted.push(name);
    return Promise.resolve();
  };
  ctx.readModelData = (name: string, spec?: string) =>
    Promise.resolve((opts.modelData?.[name] ?? []).filter((r) => spec === undefined || r.specName === spec));
  return { ...result, ctx, getDeletedResources: () => [...deleted] };
}

/** Deep clone. */
export function clone<T>(v: T): T {
  return structuredClone(v);
}
