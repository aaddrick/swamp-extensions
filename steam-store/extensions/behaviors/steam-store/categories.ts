/**
 * `@aaddrick/steam-store/categories` — `IStoreBrowseService/GetStoreCategories`.
 *
 * The ID → name table for `categories.*_categoryids` on store items. `type`
 * groups them: 0 store section, 1 player modes, 2 features, 3 controller.
 *
 * Verification: schema-verified on a captured response (72 categories).
 *
 * @module
 */
import { z } from "npm:zod@4";
import { BaseUrlSchema } from "../../lib/args.ts";
import { type Ctx, type Handle, httpOptions, type HttpSeam } from "../../lib/context.ts";
import { CategoriesResponseSchema } from "../../lib/schemas.ts";
import { API_BASE, callService } from "../../lib/steam.ts";

const GlobalArgsSchema = z.object({
  language: z.string().min(1).default("english").describe("Steam language name for category names"),
  baseUrl: BaseUrlSchema,
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const CategoryEntrySchema = z.object({
  name: z.string(),
  type: z.number().int().nullable(),
  internal_name: z.string().nullable(),
});

/** Behavior definition for `IStoreBrowseService/GetStoreCategories`. */
export const behavior = {
  type: "@aaddrick/steam-store/categories",
  version: "2026.11.03.1",
  description: "Sync the Steam store category ID → name table (GetStoreCategories)",
  globalArguments: GlobalArgsSchema,
  resources: {
    categories: {
      description: "`byId` maps categoryid (string) → {name, type, internal_name}",
      schema: z.object({
        language: z.string(),
        fetchedAt: z.iso.datetime(),
        count: z.number().int().nonnegative(),
        byId: z.record(z.string(), CategoryEntrySchema),
      }),
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  methods: {
    sync: {
      description: "Fetch every store category in the configured language",
      arguments: z.object({}),
      execute: async (args: HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        const raw = await callService(
          g.baseUrl ?? API_BASE,
          "IStoreBrowseService/GetStoreCategories/v1/",
          { language: g.language },
          httpOptions(args, ctx),
        );
        const { categories } = CategoriesResponseSchema.parse(raw);
        if (categories.length === 0) throw new Error("GetStoreCategories returned no categories");
        const byId: Record<string, z.infer<typeof CategoryEntrySchema>> = {};
        for (const c of categories) {
          byId[String(c.categoryid)] = {
            name: c.display_name ?? "",
            type: c.type ?? null,
            internal_name: c.internal_name ?? null,
          };
        }
        const handle = await ctx.writeResource("categories", "categories", {
          language: g.language,
          fetchedAt: new Date().toISOString(),
          count: categories.length,
          byId,
        });
        return { dataHandles: [handle] };
      },
    },
  },
};
