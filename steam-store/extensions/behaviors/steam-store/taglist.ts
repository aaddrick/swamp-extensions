/**
 * `@aaddrick/steam-store/taglist` — `IStoreService/GetTagList`.
 *
 * Store items carry tag IDs only; this is the ID → name table. `sync` sends
 * the previous `version_hash`; the "unchanged" answer is `{"response": {}}`,
 * byte-identical to the answer for a missing `language`, so `language` is
 * always sent and an empty answer keeps the previous table and hash.
 *
 * Verification: live-verified 2026-11-03 (full list, then "unchanged" for
 * the stored hash); schema-verified offline on captured full and empty
 * responses.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { acceptGlobalArgs, BaseUrlSchema } from "../../lib/args.ts";
import { type Ctx, type Handle, httpOptions, type HttpSeam } from "../../lib/context.ts";
import { TagListResourceSchema, TagListResponseSchema } from "../../lib/schemas.ts";
import { API_BASE, buildQueryUrl, callServiceUrl } from "../../lib/steam.ts";

const GlobalArgsSchema = z.object({
  language: z.string().min(1).default("english").describe("Steam language name for tag names"),
  baseUrl: BaseUrlSchema,
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const SyncArgsSchema = z.strictObject({
  force: z.boolean().default(false).describe("Ignore the cached hash and refetch the full list"),
});
type SyncArgs = z.infer<typeof SyncArgsSchema>;

/** Instance name of the stored tag table. */
export const TAGLIST_INSTANCE = "taglist";

const definition = acceptGlobalArgs({
  type: "@aaddrick/steam-store/taglist",
  version: "2026.11.03.1",
  description: "Sync the Steam store tag ID → name table (IStoreService/GetTagList), cached by version hash",
  globalArguments: GlobalArgsSchema,
  resources: {
    taglist: {
      description: "Tag table: `byId` maps tagid (string) → name, plus `versionHash` and `language`",
      schema: TagListResourceSchema,
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  methods: {
    sync: {
      description: "Fetch the tag list, or keep the cached one when Steam reports it unchanged",
      arguments: SyncArgsSchema,
      execute: async (args: SyncArgs & HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        const prevRaw = await ctx.readResource(TAGLIST_INSTANCE);
        const prev = prevRaw ? TagListResourceSchema.safeParse(prevRaw) : null;
        // A hash is only meaningful for the same language: the server may call a
        // table "unchanged" while our cached names are in another language.
        const usable = prev?.success && prev.data.language === g.language && !args.force ? prev.data : null;

        ctx.logger.info("Fetching the tag list ({language}, cached hash {hash})", {
          language: g.language,
          hash: usable?.versionHash ?? "none",
        });
        const url = buildQueryUrl(g.baseUrl ?? API_BASE, "IStoreService/GetTagList/v1/", {
          language: g.language,
          have_version_hash: usable?.versionHash,
        });
        const response = TagListResponseSchema.parse(await callServiceUrl(url, httpOptions(args, ctx)));

        if (!("version_hash" in response)) {
          if (!usable) {
            throw new Error(
              `GetTagList returned an empty response without a cached table to keep (language "${g.language}")`,
            );
          }
          ctx.logger.info("Tag list unchanged (hash {hash}); keeping {count} cached tags", {
            hash: usable.versionHash,
            count: usable.count,
          });
          return { dataHandles: [] };
        }

        const byId: Record<string, string> = {};
        for (const t of response.tags) byId[String(t.tagid)] = t.name;
        const handle = await ctx.writeResource("taglist", TAGLIST_INSTANCE, {
          versionHash: response.version_hash,
          language: g.language,
          fetchedAt: new Date().toISOString(),
          count: response.tags.length,
          byId,
        });
        ctx.logger.info("Stored {count} tags (hash {hash})", {
          count: response.tags.length,
          hash: response.version_hash,
        });
        return { dataHandles: [handle] };
      },
    },
  },
});

/** Behavior definition for `IStoreService/GetTagList`. */
export const behavior = {
  ...definition,
  type: "@aaddrick/steam-store/taglist",
  version: "2026.11.03.1",
  methods: definition.methods,
};
