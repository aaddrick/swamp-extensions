/**
 * `@aaddrick/steam-store/catalog` — `IStoreQueryService/Query`.
 *
 * `query` fetches one page and stores the response as returned. `scan`
 * sweeps every page of a query into per-page resources plus a `scan-meta`
 * marker, so a sweep that fails part-way keeps what it fetched and can be
 * resumed with `fromPage`.
 *
 * Verification: live-verified 2026-11-03 (`deno task test:live` and the
 * `live-smoke` workflow): `query` on a 3-item page and past the end; `scan`
 * to completion on a 17-item filter and resumed into the empty end-of-results
 * page. Offline: schema-verified against captured responses. Sort stability
 * comes from live observation recorded in `docs/api-notes.md`.
 *
 * @module
 */
import { z } from "npm:zod@4";
import {
  acceptGlobalArgs,
  BaseUrlSchema,
  type DataRequest,
  DataRequestSchema,
  SCAN_DEFAULT_DATA_REQUEST,
  type TypeFilters,
  TypeFiltersSchema,
} from "../../lib/args.ts";
import { type Ctx, type Handle, httpOptions, type HttpSeam } from "../../lib/context.ts";
import { QueryPageSchema, type ScanMeta, ScanMetaSchema, ScanPageSchema, type StoreItem } from "../../lib/schemas.ts";
import { API_BASE, callService, defaultSleep, hashJson } from "../../lib/steam.ts";

const QUERY_PATH = "IStoreQueryService/Query/v1/";

const GlobalArgsSchema = z.object({
  language: z.string().min(1).default("english").describe("Steam language name; controls names and descriptions"),
  countryCode: z.string().length(2).default("US").describe("ISO country code; controls prices and visibility"),
  baseUrl: BaseUrlSchema,
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/**
 * `sort` values, from fetching the same page twice: omitted (`null`) = random
 * order per request (unusable for paging); 1 = same set, order changes;
 * 2 = stable, appid ascending; 4 = stable, roughly newest first;
 * 3 and 5–13 = unstable. None sorts by review count.
 */
const SortSchema = z.number().int().min(1).max(13).nullable().default(2).describe(
  "Sort order (default 2 = appid ascending, stable). null omits it: random order per request",
);

const QueryShape = {
  count: z.number().int().min(1).max(1000).default(1000).describe(
    "Items per page, 1–1000. Values above 1000 are rejected by this schema (Steam itself would silently clamp them to 1000)",
  ),
  sort: SortSchema,
  typeFilters: TypeFiltersSchema.optional().describe("Item types to include; none set = everything"),
  releasedOnly: z.boolean().default(false).describe("Drop unreleased / coming-soon items server-side"),
};

const QueryArgsSchema = z.strictObject({
  start: z.number().int().nonnegative().default(0).describe("Zero-based offset"),
  ...QueryShape,
  dataRequest: DataRequestSchema.optional().describe(
    "Blocks to include per item. Omitted = response has `metadata` and `ids` only, no `store_items`",
  ),
});
type QueryArgs = z.infer<typeof QueryArgsSchema>;

const ScanArgsSchema = z.strictObject({
  ...QueryShape,
  dataRequest: DataRequestSchema.default(SCAN_DEFAULT_DATA_REQUEST).describe(
    "Blocks to include per item (default: reviews, basic info, 20 tags, purchase options, release, platforms ≈ 2.9 MB/page)",
  ),
  delay: z.number().min(0).default(0.5).describe("Seconds to wait between pages"),
  maxPages: z.number().int().positive().optional().describe("Stop after this many pages (scan stays incomplete)"),
  fromPage: z.number().int().nonnegative().default(0).describe(
    "Resume an incomplete scan at this page; requires identical parameters",
  ),
  dropComingSoon: z.boolean().default(true).describe("Drop items flagged `is_coming_soon`"),
});
type ScanArgs = z.infer<typeof ScanArgsSchema>;

/** Parameters that define one query, used to build `input_json`. */
export interface QueryParams {
  start: number;
  count: number;
  sort: number | null;
  typeFilters?: TypeFilters;
  releasedOnly: boolean;
  dataRequest?: DataRequest;
  language: string;
  countryCode: string;
}

/** Build the Query `input_json` object. Omitted options are omitted, not sent as defaults. */
export function buildQueryInput(p: QueryParams): Record<string, unknown> {
  const filters: Record<string, unknown> = {};
  if (p.typeFilters && Object.keys(p.typeFilters).length > 0) filters.type_filters = p.typeFilters;
  if (p.releasedOnly) filters.released_only = true;
  const query: Record<string, unknown> = { start: p.start, count: p.count };
  if (p.sort !== null) query.sort = p.sort;
  if (Object.keys(filters).length > 0) query.filters = filters;
  const input: Record<string, unknown> = {
    query,
    context: { language: p.language, country_code: p.countryCode },
  };
  if (p.dataRequest) input.data_request = p.dataRequest;
  return input;
}

/** Instance name of scan page `n`. */
export function pageInstance(n: number): string {
  return `page-${String(n).padStart(4, "0")}`;
}

/** Instance name of the scan marker. */
export const SCAN_META = "scan-meta";

/** Split a page's items into kept items and drop counts, updating `seen`. */
export function filterPageItems(
  items: readonly StoreItem[],
  seen: Set<number>,
  dropComingSoon: boolean,
): { kept: StoreItem[]; dropped: { duplicate: number; unsuccessful: number; comingSoon: number; noAppid: number } } {
  const dropped = { duplicate: 0, unsuccessful: 0, comingSoon: 0, noAppid: 0 };
  const kept: StoreItem[] = [];
  for (const item of items) {
    if (item.success !== 1) dropped.unsuccessful++;
    else if (item.appid === undefined || item.appid === 0) dropped.noAppid++;
    else if (dropComingSoon && item.is_coming_soon) dropped.comingSoon++;
    else if (seen.has(item.appid)) dropped.duplicate++;
    else {
      seen.add(item.appid);
      kept.push(item);
    }
  }
  return { kept, dropped };
}

const definition = acceptGlobalArgs({
  type: "@aaddrick/steam-store/catalog",
  version: "2026.11.03.1",
  description: "Query the Steam store catalog (IStoreQueryService/Query): one page, or a resumable full sweep",
  globalArguments: GlobalArgsSchema,
  resources: {
    query: {
      description: "One Query response as returned (`metadata`, `ids`, `store_items`)",
      schema: QueryPageSchema,
      lifetime: "infinite",
      garbageCollection: 5,
    },
    page: {
      description: "One scan page: raw page metadata plus deduped `store_items` and drop counts",
      schema: ScanPageSchema,
      lifetime: "infinite",
      garbageCollection: 2,
    },
    scanMeta: {
      description: "Scan marker: parameters, hash, progress and completeness",
      schema: ScanMetaSchema,
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  files: {
    scanLog: {
      description: "Scan progress, one line per page",
      contentType: "text/plain",
      lifetime: "30d",
      garbageCollection: 5,
      streaming: true,
    },
  },
  methods: {
    query: {
      description: "Fetch one page of a catalog query and store the response as returned",
      arguments: QueryArgsSchema,
      /** Live-verified 2026-11-03; schema-verified offline on a captured page (see `docs/api-notes.md`). */
      execute: async (args: QueryArgs & HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        ctx.logger.info("Querying the catalog at start {start} ({count}/page, sort {sort})", {
          start: args.start,
          count: args.count,
          sort: args.sort ?? "none",
        });
        const input = buildQueryInput({ ...args, language: g.language, countryCode: g.countryCode });
        const raw = await callService(g.baseUrl ?? API_BASE, QUERY_PATH, input, httpOptions(args, ctx));
        const page = QueryPageSchema.parse(raw);
        ctx.logger.info("Query start {start}: {count} of {total}", {
          start: args.start,
          count: page.metadata.count ?? 0,
          total: page.metadata.total_matching_records,
        });
        const handle = await ctx.writeResource("query", `query-${args.start}`, raw);
        return { dataHandles: [handle] };
      },
    },
    scan: {
      description: "Sweep every page of a catalog query into per-page resources (resumable)",
      arguments: ScanArgsSchema,
      /**
       * Schema-verified on items derived from a captured page and on the captured
       * end-of-results page (`query_end.json`); the paging loop is unit-tested
       * against a stub server. Live-verified 2026-11-03 on a one-page scan and a
       * resume into the empty end-of-results page (not on a full sweep).
       */
      execute: async (args: ScanArgs & HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        const http = httpOptions(args, ctx);
        const sleep = args._http?.sleep ?? ((ms: number) => defaultSleep(ms, ctx.signal));
        const params = {
          count: args.count,
          sort: args.sort,
          typeFilters: args.typeFilters ?? null,
          releasedOnly: args.releasedOnly,
          dataRequest: args.dataRequest,
          dropComingSoon: args.dropComingSoon,
          language: g.language,
          countryCode: g.countryCode,
        };
        const paramsHash = await hashJson(params);
        const prevRaw = await ctx.readResource(SCAN_META);
        const prev = prevRaw ? ScanMetaSchema.parse(prevRaw) : null;

        // Resuming: parameters must match, and every earlier page must exist (it seeds dedupe).
        const seen = new Set<number>();
        let uniqueItems = 0;
        if (args.fromPage > 0) {
          if (!prev) throw new Error(`Cannot resume at page ${args.fromPage}: no previous scan-meta`);
          if (prev.paramsHash !== paramsHash) {
            throw new Error(`Cannot resume at page ${args.fromPage}: scan parameters differ from the previous scan`);
          }
          if (prev.pages < args.fromPage) {
            throw new Error(`Cannot resume at page ${args.fromPage}: previous scan only reached page ${prev.pages}`);
          }
          for (let n = 0; n < args.fromPage; n++) {
            const stored = await ctx.readResource(pageInstance(n));
            if (!stored) throw new Error(`Cannot resume: ${pageInstance(n)} is missing`);
            for (const item of ScanPageSchema.parse(stored).store_items) {
              if (item.appid) seen.add(item.appid);
            }
          }
          uniqueItems = seen.size;
        }

        ctx.logger.info("Scanning from page {fromPage} ({count}/page, sort {sort})", {
          fromPage: args.fromPage,
          count: args.count,
          sort: args.sort ?? "none",
        });
        const now = () => new Date().toISOString();
        const meta: ScanMeta = {
          paramsHash,
          params,
          startedAt: args.fromPage > 0 && prev ? prev.startedAt : now(),
          updatedAt: now(),
          totalMatchingRecords: args.fromPage > 0 && prev ? prev.totalMatchingRecords : null,
          pages: args.fromPage,
          uniqueItems,
          complete: false,
          highWater: prev?.highWater ?? 0,
        };
        const handles: Handle[] = [];
        // The marker is first written once this run has stored a page (or reached the end). A run
        // that fails before that leaves the previous marker as it was: the previous scan's pages are
        // all still stored, so a complete scan must not be downgraded by a re-scan that stored nothing.
        let metaHandle: Handle | undefined;

        const log = ctx.createFileWriter("scanLog", "scan-log");
        let page = args.fromPage;
        let reachedEnd = false;
        try {
          while (args.maxPages === undefined || page - args.fromPage < args.maxPages) {
            const start = page * args.count;
            const input = buildQueryInput({ ...params, start, typeFilters: args.typeFilters });
            const raw = await callService(g.baseUrl ?? API_BASE, QUERY_PATH, input, http);
            const parsed = QueryPageSchema.parse(raw); // throws before anything for this page is written
            const total = parsed.metadata.total_matching_records;
            const items = parsed.store_items ?? [];
            if (items.length === 0) {
              reachedEnd = true;
              await log.writeLine(`${start}/${total} empty page: end of results`);
              break;
            }
            const { kept, dropped } = filterPageItems(items, seen, args.dropComingSoon);
            handles.push(
              await ctx.writeResource("page", pageInstance(page), {
                page,
                start,
                metadata: parsed.metadata,
                store_items: kept,
                dropped,
              }),
            );
            uniqueItems += kept.length;
            page++;
            meta.pages = page;
            meta.highWater = Math.max(meta.highWater, page);
            meta.totalMatchingRecords = total;
            meta.uniqueItems = uniqueItems;
            meta.updatedAt = now();
            // The marker goes down straight after the page, before anything else that can fail: from
            // here on the stored marker describes this run (incomplete), never an older complete scan
            // sitting over a page written with new parameters.
            metaHandle = await ctx.writeResource("scanMeta", SCAN_META, meta);
            const line = `${Math.min(start + args.count, total)}/${total} page ${page - 1}: ${kept.length} kept, ` +
              `dropped ${dropped.duplicate} dup / ${dropped.unsuccessful} failed / ${dropped.comingSoon} coming-soon`;
            await log.writeLine(line);
            ctx.logger.info("Page {page} ({done}/{total}): {kept} kept, {dropped} dropped", {
              page: page - 1,
              done: Math.min(start + args.count, total),
              total,
              kept: kept.length,
              dropped: dropped.duplicate + dropped.unsuccessful + dropped.comingSoon + dropped.noAppid,
            });
            if (start + args.count >= total) {
              reachedEnd = true;
              break;
            }
            if (args.delay > 0) await sleep(args.delay * 1000);
          }

          if (reachedEnd) {
            // Pages past the end left over from an earlier, longer scan. If this run stored no page,
            // mark the scan incomplete first, so a failed delete cannot leave a "complete" marker
            // over pages that are partly gone.
            if (metaHandle === undefined && page < meta.highWater) {
              metaHandle = await ctx.writeResource("scanMeta", SCAN_META, meta);
            }
            for (let n = page; n < meta.highWater; n++) {
              if (!ctx.deleteResource) {
                throw new Error("context.deleteResource is unavailable; cannot drop stale pages");
              }
              await ctx.deleteResource(pageInstance(n));
            }
            meta.highWater = page;
            meta.complete = true;
            meta.updatedAt = now();
            metaHandle = await ctx.writeResource("scanMeta", SCAN_META, meta);
            await log.writeLine(`complete: ${page} pages, ${uniqueItems} unique items`);
            ctx.logger.info("Scan complete: {pages} pages, {uniqueItems} unique items", {
              pages: page,
              uniqueItems,
            });
          } else {
            await log.writeLine(`stopped after maxPages at page ${page}; resume with fromPage=${page}`);
            ctx.logger.info("Scan stopped after maxPages at page {page}; resume with fromPage={page}", { page });
          }
        } catch (err) {
          // Finalise the log on the error path too, but never let a finalise failure replace the
          // error that stopped the scan.
          try {
            handles.push(await log.finalize());
          } catch (finalizeErr) {
            ctx.logger.warning("Could not finalize the scan log after an error: {error}", {
              error: finalizeErr instanceof Error ? finalizeErr.message : String(finalizeErr),
            });
          }
          throw err;
        }
        handles.push(await log.finalize());
        if (metaHandle) handles.push(metaHandle);
        return { dataHandles: handles };
      },
    },
  },
});

/** Behavior definition for `IStoreQueryService/Query`. */
export const behavior = {
  ...definition,
  type: "@aaddrick/steam-store/catalog",
  version: "2026.11.03.1",
  methods: definition.methods,
};
