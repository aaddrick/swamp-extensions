/**
 * `@aaddrick/steam-store/items` — `IStoreBrowseService/GetItems`.
 *
 * Looks up store items by any of the five verified ID kinds (`appid`,
 * `packageid`, `bundleid`, `tagid`, `creatorid`), chunked at 100 IDs per
 * request (100 verified in normal use, 250 also seen, ceiling unverified).
 * Items come back in request order; the stored result keeps that order.
 *
 * Unknown or invalid IDs are not dropped: Steam answers them in place with a
 * stub item (`success` != 1, e.g. 15, with `appid: 0` and `name: ""`), and
 * the stored result keeps it so positions still line up with `ids`.
 * Consumers must filter `success !== 1` themselves (`select` does).
 *
 * Verification: live-verified 2026-11-03 for all five ID kinds plus a
 * nonexistent appid; schema-verified offline on the captured response.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { acceptGlobalArgs, BaseUrlSchema, type DataRequest, DataRequestSchema } from "../../lib/args.ts";
import { type Ctx, type Handle, httpOptions, type HttpSeam } from "../../lib/context.ts";
import { GetItemsResponseSchema, type StoreItem, type StoreItemId, StoreItemIdSchema } from "../../lib/schemas.ts";
import { API_BASE, callService, type HttpOptions } from "../../lib/steam.ts";

/** Maximum IDs per GetItems request. */
export const GET_ITEMS_CHUNK = 100;

const GlobalArgsSchema = z.object({
  language: z.string().min(1).default("english").describe("Steam language name"),
  countryCode: z.string().length(2).default("US").describe("ISO country code; sets currency and region"),
  baseUrl: BaseUrlSchema,
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const GetArgsSchema = z.strictObject({
  ids: z.array(StoreItemIdSchema).min(1).describe(
    'IDs to look up, e.g. [{"appid": 1145360}, {"packageid": 7}] — exactly one key per object',
  ),
  dataRequest: DataRequestSchema.default({}).describe("Blocks to include per item ({} = base fields only)"),
  name: z.string().min(1).default("items").describe("Instance name for the stored result"),
});
type GetArgs = z.infer<typeof GetArgsSchema>;

/** Split a list into chunks of at most `size`. */
export function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Fetch items for `ids` in chunks, preserving order. Shared with `media`.
 * Throws when a chunk returns a different number of items than requested.
 */
export async function fetchItems(
  base: string,
  ids: readonly StoreItemId[],
  dataRequest: DataRequest,
  context: { language: string; countryCode: string },
  http: HttpOptions,
): Promise<StoreItem[]> {
  const items: StoreItem[] = [];
  for (const part of chunk(ids, GET_ITEMS_CHUNK)) {
    const raw = await callService(base, "IStoreBrowseService/GetItems/v1/", {
      ids: part,
      context: { language: context.language, country_code: context.countryCode },
      data_request: dataRequest,
    }, http);
    const got = GetItemsResponseSchema.parse(raw).store_items ?? [];
    if (got.length !== part.length) {
      throw new Error(`GetItems returned ${got.length} items for ${part.length} IDs; order can no longer be trusted`);
    }
    items.push(...got);
  }
  return items;
}

const definition = acceptGlobalArgs({
  type: "@aaddrick/steam-store/items",
  version: "2026.11.03.1",
  description: "Look up Steam store items by appid, packageid, bundleid, tagid or creatorid (GetItems)",
  globalArguments: GlobalArgsSchema,
  resources: {
    items: {
      description: "Requested IDs, the data_request used, and `store_items` in request order",
      schema: z.looseObject({
        ids: z.array(StoreItemIdSchema),
        dataRequest: DataRequestSchema,
        store_items: z.array(z.looseObject({})),
      }),
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  methods: {
    get: {
      description: "Fetch store items for a list of IDs (chunked at 100 per request)",
      arguments: GetArgsSchema,
      execute: async (args: GetArgs & HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        ctx.logger.info("Fetching {n} store items ({language}, {countryCode})", {
          n: args.ids.length,
          language: g.language,
          countryCode: g.countryCode,
        });
        const items = await fetchItems(g.baseUrl ?? API_BASE, args.ids, args.dataRequest, g, httpOptions(args, ctx));
        const failed = items.filter((i) => i.success !== 1).length;
        if (failed > 0) {
          ctx.logger.warning("{failed} of {total} items returned success != 1", { failed, total: items.length });
        }
        const handle = await ctx.writeResource("items", args.name, {
          ids: args.ids,
          dataRequest: args.dataRequest,
          store_items: items,
        });
        ctx.logger.info("Stored {n} store items as {name}", { n: items.length, name: args.name });
        return { dataHandles: [handle] };
      },
    },
  },
});

/** Behavior definition for `IStoreBrowseService/GetItems`. */
export const behavior = {
  ...definition,
  type: "@aaddrick/steam-store/items",
  version: "2026.11.03.1",
  methods: definition.methods,
};
