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

/** Merge the test seam with the context's abort signal and a retry logger. */
export function httpOptions(seam: HttpSeam, ctx: { signal?: AbortSignal; logger: Logger }): HttpOptions {
  return {
    signal: ctx.signal,
    onRetry: ({ attempt, delayMs, reason }) =>
      ctx.logger.warning("Request failed ({reason}); retry {attempt} in {seconds}s", {
        reason,
        attempt,
        seconds: delayMs / 1000,
      }),
    ...seam._http,
  };
}
