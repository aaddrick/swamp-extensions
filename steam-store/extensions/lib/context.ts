/**
 * The subset of swamp's method context the behaviors use, typed once.
 *
 * @module
 */
import type { HttpOptions } from "./steam.ts";

/** A data handle returned by writes. Only the fields this extension reads are typed. */
export interface Handle {
  name: string;
}

/** Structured logger (LogTape-style `{placeholder}` messages). */
export interface Logger {
  info(message: string, props?: Record<string, unknown>): void;
  warning(message: string, props?: Record<string, unknown>): void;
  debug(message: string, props?: Record<string, unknown>): void;
}

/** File writer returned by `createFileWriter`. */
export interface FileWriter {
  writeAll(content: Uint8Array): Promise<Handle>;
  writeText(text: string): Promise<Handle>;
  writeLine(line: string): Promise<void>;
  finalize(): Promise<Handle>;
}

/** Method context fields used across behaviors. */
export interface Ctx<G> {
  globalArgs: G;
  logger: Logger;
  signal?: AbortSignal;
  writeResource(specName: string, name: string, data: Record<string, unknown>): Promise<Handle>;
  readResource(instanceName: string, version?: number): Promise<Record<string, unknown> | null>;
  deleteResource?(instanceName: string): Promise<void>;
  createFileWriter(specName: string, name: string, overrides?: { contentType?: string }): FileWriter;
}

/** Test seam carried on method args. Never set by workflows. */
export interface HttpSeam {
  /** Injected HTTP options (fetch, sleep, retry delays). */
  _http?: HttpOptions;
}

/**
 * HTTP options for a behavior run: the context's abort signal, a retry logger,
 * and whatever the test seam injects.
 *
 * The seam may replace any option except `signal`: a seam signal is combined
 * with `ctx.signal` (either one aborting cancels the request), so a test that
 * injects its own signal can never disconnect the run from swamp's
 * cancellation. Production passes no seam, so the signal is `ctx.signal`.
 */
export function httpOptions(seam: HttpSeam, ctx: { signal?: AbortSignal; logger: Logger }): HttpOptions {
  const { signal: seamSignal, ...injected } = seam._http ?? {};
  const signals = [ctx.signal, seamSignal].filter((s): s is AbortSignal => s !== undefined);
  return {
    onRetry: ({ attempt, delayMs, reason }) =>
      ctx.logger.warning("Request failed ({reason}); retry {attempt} in {seconds}s", {
        reason,
        attempt,
        seconds: delayMs / 1000,
      }),
    ...injected,
    signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
  };
}
