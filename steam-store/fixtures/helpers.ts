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
}

/** A handler answers one request: a JSON body (status 200), or a full Response. */
export type Handler = (call: Call) => unknown | Response;

/** JSON response helper. */
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/**
 * A fetch stub that routes by URL pathname suffix. Unmatched requests throw,
 * so a request to an unexpected endpoint fails the test loudly.
 */
export function stubFetch(
  routes: Record<string, Handler | Handler[]>,
): { http: HttpOptions; calls: Call[]; sleeps: number[] } {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const queues = new Map<string, Handler[]>();
  for (const [k, v] of Object.entries(routes)) queues.set(k, Array.isArray(v) ? [...v] : [v]);
  const fetch = (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const raw = url.searchParams.get("input_json");
    const call: Call = { url, inputJson: raw ? JSON.parse(raw) : null };
    calls.push(call);
    const key = [...queues.keys()].find((k) => url.pathname.endsWith(k) || url.href.startsWith(k));
    if (!key) return Promise.reject(new Error(`unrouted request: ${url.href}`));
    const q = queues.get(key)!;
    // A list of handlers is consumed in order; the last one repeats.
    const handler = q.length > 1 ? q.shift()! : q[0];
    try {
      const out = handler(call);
      return Promise.resolve(out instanceof Response ? out : json(out));
    } catch (err) {
      return Promise.reject(err);
    }
  };
  return {
    http: { fetch: fetch as typeof globalThis.fetch, sleep: (ms) => (sleeps.push(ms), Promise.resolve()) },
    calls,
    sleeps,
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
