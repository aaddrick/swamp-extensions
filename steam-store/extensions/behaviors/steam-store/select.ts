/**
 * `@aaddrick/steam-store/select` — filter, group, sort and export stored
 * store items. Pure logic over data other behaviors already stored; makes no
 * requests.
 *
 * Fully generic: it carries no criteria of its own. A CEL `selector` over the
 * flattened row (see `lib/rows.ts` for the fields), named `tagGroups`,
 * `sortBy` keys and a `columns` projection all arrive as arguments.
 *
 * Sources: the `catalog` global names a behavior whose `page` (scan), `query`
 * or `items` data supplies the store items. When a scan marker exists the
 * scan must be complete unless `allowPartial` is set, and only pages the
 * marker covers are read.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { acceptGlobalArgs } from "../../lib/args.ts";
import type { Ctx, Handle } from "../../lib/context.ts";
import { type Row, type TagNames, toRow } from "../../lib/rows.ts";
import { ScanMetaSchema, type StoreItem, StoreItemSchema, TagListResourceSchema } from "../../lib/schemas.ts";
import { applyTagGroups, project, selectRows, sortRows, toCsv } from "../../lib/select.ts";

const GlobalArgsSchema = z.object({
  catalog: z.string().min(1).describe("Name of the catalog or items behavior whose stored items to read"),
  taglist: z.string().min(1).optional().describe("Name of the taglist behavior used for tag names"),
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const ColumnSchema = z.union([
  z.string().min(1),
  z.strictObject({
    field: z.string().min(1),
    header: z.string().min(1).optional(),
    join: z.string().optional().describe("List separator for array fields"),
  }),
]);

const SelectArgsSchema = z.strictObject({
  selector: z.string().min(1).optional().describe(
    "CEL predicate over a row, e.g. `reviewScore == 9 && reviewCount < 2000`. Omitted = keep every row",
  ),
  tagGroups: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.array(z.number().int())).default({})
    .describe("{name: tagids[]} → boolean field `name` and `nameTags` (matching names) on each row"),
  sortBy: z.array(z.tuple([z.string().min(1), z.enum(["asc", "desc"])])).default([]).describe(
    'Stable multi-key sort, e.g. [["percentPositive", "desc"], ["reviewCount", "desc"]]; nulls last',
  ),
  columns: z.array(ColumnSchema).optional().describe("CSV columns (field or {field, header, join}); default all"),
  csvBooleans: z.tuple([z.string(), z.string()]).default(["true", "false"]).describe("CSV text for true/false"),
  onError: z.enum(["throw", "exclude", "include"]).default("throw").describe(
    "When the selector fails on a row (e.g. comparing null): fail the run, drop the row, or keep it",
  ),
  allowPartial: z.boolean().default(false).describe("Accept an incomplete scan (only its finished pages)"),
  writeRows: z.boolean().default(true).describe("Also store the selected rows as a JSON resource"),
  name: z.string().min(1).default("selection").describe("Instance name for outputs"),
});
type SelectArgs = z.infer<typeof SelectArgsSchema>;

/** One record from `readModelData`. */
interface DataRecord {
  name: string;
  specName?: string;
  attributes: Record<string, unknown>;
}

type ReadModelData = (modelName: string, specName?: string) => Promise<DataRecord[]>;
type CelEnv = { parse(expr: string): (vars: Record<string, unknown>) => unknown };

/** Collect store items from a source behavior's records, in page/request order. */
export function collectItems(
  records: readonly DataRecord[],
  allowPartial: boolean,
): { items: StoreItem[]; source: string; pages: number | null; complete: boolean } {
  const meta = records.find((r) => r.specName === "scanMeta");
  const pages = records.filter((r) => r.specName === "page");
  if (meta || pages.length > 0) {
    if (!meta) throw new Error("Catalog has scan pages but no scan-meta marker");
    const m = ScanMetaSchema.parse(meta.attributes);
    if (!m.complete && !allowPartial) {
      throw new Error(
        `Catalog scan is incomplete (${m.pages} pages written). Resume it with fromPage=${m.pages}, or set allowPartial`,
      );
    }
    const covered = pages
      .map((r) => ({ n: Number(r.attributes.page), r }))
      .filter((p) => Number.isInteger(p.n) && p.n < m.pages)
      .sort((a, b) => a.n - b.n);
    if (covered.length !== m.pages) {
      throw new Error(`scan-meta covers ${m.pages} pages but ${covered.length} are stored`);
    }
    return {
      items: covered.flatMap((p) => z.array(StoreItemSchema).parse(p.r.attributes.store_items)),
      source: "scan",
      pages: m.pages,
      complete: m.complete,
    };
  }
  const lists = records.filter((r) => r.specName === "query" || r.specName === "items")
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (lists.length === 0) throw new Error("Source behavior has no page, query or items data");
  return {
    items: lists.flatMap((r) => z.array(StoreItemSchema).parse(r.attributes.store_items ?? [])),
    source: lists.map((r) => r.specName).join(","),
    pages: null,
    complete: true,
  };
}

/** Build rows from items: success only, deduped by (item_type, id), tag groups applied. */
export function buildRows(items: readonly StoreItem[], tagNames: TagNames, tagGroups: Record<string, number[]>): Row[] {
  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const item of items) {
    if (item.success !== 1) continue;
    const key = `${item.item_type ?? 0}:${item.id ?? item.appid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(applyTagGroups(toRow(item, tagNames), tagGroups, tagNames));
  }
  return rows;
}

const definition = acceptGlobalArgs({
  type: "@aaddrick/steam-store/select",
  version: "2026.11.03.1",
  description: "Filter, tag-group, sort and export stored Steam store items with a CEL selector (no requests)",
  globalArguments: GlobalArgsSchema,
  reports: ["@aaddrick/steam-store/rows-summary"],
  resources: {
    rows: {
      description: "Selected rows (flattened store items) and how they were selected",
      schema: z.object({
        count: z.number().int().nonnegative(),
        scanned: z.number().int().nonnegative(),
        source: z.string().describe("Which data the items came from: scan, query, items"),
        sourceComplete: z.boolean().describe("false when an incomplete scan was read (allowPartial)"),
        selector: z.string().nullable(),
        tagGroups: z.record(z.string(), z.array(z.number().int())),
        errors: z.array(z.object({ appid: z.unknown(), id: z.unknown(), message: z.string() })),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  files: {
    csv: {
      description:
        "Selected rows as RFC 4180 CSV (CRLF; fields with commas, quotes or newlines are quoted; text cells starting with = + - @ tab or CR get a leading ')",
      contentType: "text/csv",
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  methods: {
    select: {
      description: "Select rows from stored catalog/items data and write them as a resource and a CSV",
      arguments: SelectArgsSchema,
      execute: async (
        args: SelectArgs,
        ctx: Ctx<GlobalArgs> & { readModelData: ReadModelData; createCelEnvironment: () => CelEnv },
      ): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        ctx.logger.info("Selecting rows from {catalog} (taglist {taglist}, selector {selector})", {
          catalog: g.catalog,
          taglist: g.taglist ?? "none",
          selector: args.selector ?? "none",
        });

        let tagNames: TagNames = {};
        if (g.taglist) {
          const rec = (await ctx.readModelData(g.taglist, "taglist"))[0];
          if (!rec) throw new Error(`Taglist behavior "${g.taglist}" has no stored tag list; run its sync first`);
          tagNames = TagListResourceSchema.parse(rec.attributes).byId;
        }

        const records = await ctx.readModelData(g.catalog);
        if (records.length === 0) throw new Error(`Catalog behavior "${g.catalog}" has no stored data`);
        const { items, source, pages, complete } = collectItems(records, args.allowPartial);
        if (!complete) {
          ctx.logger.warning("Reading an incomplete scan ({pages} pages); results are partial", { pages });
        }

        // Compile before building rows so a syntax error fails fast.
        const predicate = args.selector
          ? (() => {
            const fn = ctx.createCelEnvironment().parse(args.selector);
            return (row: Row) => fn(row);
          })()
          : null;

        const rows = buildRows(items, tagNames, args.tagGroups);
        const { kept, errors } = selectRows(rows, predicate, args.onError);
        const sorted = sortRows(kept, args.sortBy);
        if (errors.length > 0) {
          ctx.logger.warning("Selector failed on {n} rows (onError={mode})", { n: errors.length, mode: args.onError });
        }
        ctx.logger.info("Selected {kept} of {total} rows from {source}{pages}", {
          kept: sorted.length,
          total: rows.length,
          source,
          pages: pages === null ? "" : ` (${pages} pages)`,
        });

        const handles: Handle[] = [];
        if (args.writeRows) {
          handles.push(
            await ctx.writeResource("rows", args.name, {
              count: sorted.length,
              scanned: rows.length,
              source,
              sourceComplete: complete,
              selector: args.selector ?? null,
              tagGroups: args.tagGroups,
              errors,
              rows: sorted,
            }),
          );
        }
        const { header, records: csvRecords } = project(sorted, args.columns, { booleans: args.csvBooleans });
        handles.push(await ctx.createFileWriter("csv", `${args.name}-csv`).writeText(toCsv(header, csvRecords)));
        return { dataHandles: handles };
      },
    },
  },
});

/** Behavior definition for generic selection over stored store items. */
export const behavior = {
  ...definition,
  type: "@aaddrick/steam-store/select",
  version: "2026.11.03.1",
  methods: definition.methods,
};
