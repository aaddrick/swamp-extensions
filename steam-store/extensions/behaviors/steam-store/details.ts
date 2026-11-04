/**
 * `@aaddrick/steam-store/details` — `store.steampowered.com/api/appdetails`.
 *
 * Full store-page data for one app, including fields the storefront services
 * do not return (metacritic, genres, system requirements, critic reviews).
 * One app per request: comma-separated `appids` only work together with
 * `filters=price_overview`. The often-cited limit of ~200 requests per 5
 * minutes is unverified; HTTP 429 is retried with backoff.
 *
 * Verification: live-verified 2026-11-03 (success, `success: false`, and
 * `filters=price_overview` on a free app → `data: []`); schema-verified
 * offline on captured responses.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { acceptGlobalArgs } from "../../lib/args.ts";
import { type Ctx, type Handle, httpOptions, type HttpSeam } from "../../lib/context.ts";
import { AppDetailsResponseSchema } from "../../lib/schemas.ts";
import { buildQueryUrl, getJson, SteamResultError, STORE_BASE } from "../../lib/steam.ts";

const GlobalArgsSchema = z.object({
  cc: z.string().length(2).default("us").describe(
    "Country code for prices; without it currency follows the caller's IP",
  ),
  l: z.string().min(1).default("english").describe("Language name"),
  baseUrl: z.url().optional().describe("Override the store host (test seam / proxy)"),
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const GetArgsSchema = z.strictObject({
  appid: z.number().int().positive().describe("App ID"),
  filters: z.array(z.string().min(1)).optional().describe('Top-level keys to return, e.g. ["price_overview"]'),
});
type GetArgs = z.infer<typeof GetArgsSchema>;

const definition = acceptGlobalArgs({
  type: "@aaddrick/steam-store/details",
  version: "2026.11.03.1",
  description: "Full store-page details for one Steam app (store.steampowered.com/api/appdetails)",
  globalArguments: GlobalArgsSchema,
  resources: {
    details: {
      description: "The raw `data` block for one app (`[]` when a filter matched nothing; captured 2026-11-03)",
      schema: z.object({
        appid: z.number().int(),
        cc: z.string(),
        l: z.string(),
        filters: z.array(z.string()).nullable(),
        fetchedAt: z.iso.datetime(),
        data: z.unknown(),
      }),
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  methods: {
    get: {
      description: "Fetch appdetails for one app; `success: false` is an error",
      arguments: GetArgsSchema,
      execute: async (args: GetArgs & HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        ctx.logger.info("Fetching appdetails for appid {appid} (cc {cc}, l {l}, filters {filters})", {
          appid: args.appid,
          cc: g.cc,
          l: g.l,
          filters: args.filters?.join(",") ?? "none",
        });
        const url = buildQueryUrl(g.baseUrl ?? STORE_BASE, "api/appdetails", {
          appids: args.appid,
          cc: g.cc,
          l: g.l,
          filters: args.filters?.join(","),
        });
        const body = AppDetailsResponseSchema.parse(await getJson(url, httpOptions(args, ctx)));
        const entry = body[String(args.appid)];
        if (!entry) throw new Error(`appdetails response has no entry for appid ${args.appid}`);
        if (!entry.success) {
          throw new SteamResultError(`appdetails: no data for appid ${args.appid} (success: false)`, 0);
        }
        const handle = await ctx.writeResource("details", `details-${args.appid}`, {
          appid: args.appid,
          cc: g.cc,
          l: g.l,
          filters: args.filters ?? null,
          fetchedAt: new Date().toISOString(),
          data: entry.data ?? null,
        });
        ctx.logger.info("Stored appdetails for appid {appid} as {instance}", {
          appid: args.appid,
          instance: `details-${args.appid}`,
        });
        return { dataHandles: [handle] };
      },
    },
  },
});

/** Behavior definition for the store `appdetails` endpoint. */
export const behavior = {
  ...definition,
  type: "@aaddrick/steam-store/details",
  version: "2026.11.03.1",
  methods: definition.methods,
};
