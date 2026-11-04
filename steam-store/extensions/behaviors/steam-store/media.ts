/**
 * `@aaddrick/steam-store/media` — store-item images from the asset CDN.
 *
 * Resolves filenames through GetItems (`include_assets`) and downloads
 * `cdnBase + asset_url_format` with `${FILENAME}` replaced. That is the only
 * asset URL construction verified live (2026-11-03: Hades `header.jpg` → 200).
 * Screenshots, trailers and `community_icon` (a bare hash, not a filename)
 * use other, unverified routes and are deliberately not implemented; see
 * `docs/api-notes.md`.
 *
 * A CDN 404 or 403 for one asset is recorded in the summary's `missing` list
 * (reason `CDN HTTP 404`) and the run continues. Any other failure (retries
 * exhausted, another status, cancellation) fails the run. Every asset is
 * fetched before any file is written, so a failed run writes nothing.
 *
 * The cost of that is memory: every fetched image is held until the last one
 * arrives. `ids` is capped by the `maxIds` argument (default 100), so one
 * run holds at most `maxIds` × `assets.length` images. With the default and
 * each of the 10 asset names requested once that is 1,000 images. `assets`
 * itself is neither capped nor deduplicated, so a repeated name is fetched
 * and held again. Split larger jobs into several runs, or raise `maxIds`
 * deliberately.
 *
 * Verification: live-verified 2026-11-03 end to end (Hades `header.jpg` →
 * 200 `image/jpeg`; a tag reported missing); offline, filename resolution is
 * schema-verified on a captured GetItems response and the download is
 * unit-tested against a stub CDN.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { acceptGlobalArgs, BaseUrlSchema } from "../../lib/args.ts";
import { type Ctx, type Handle, httpOptions, type HttpSeam } from "../../lib/context.ts";
import { StoreItemIdSchema } from "../../lib/schemas.ts";
import { API_BASE, CDN_BASE, getBytes, SteamHttpError } from "../../lib/steam.ts";
import { fetchItems } from "./items.ts";

/** Asset names resolvable through `asset_url_format`. */
export const ASSET_NAMES = [
  "main_capsule",
  "small_capsule",
  "header",
  "hero_capsule",
  "library_capsule",
  "library_capsule_2x",
  "library_hero",
  "library_hero_2x",
  "page_background",
  "raw_page_background",
] as const;

const GlobalArgsSchema = z.object({
  language: z.string().min(1).default("english").describe("Steam language name (some assets are localised)"),
  countryCode: z.string().length(2).default("US").describe("ISO country code"),
  baseUrl: BaseUrlSchema,
  cdnBase: z.url().default(CDN_BASE).describe("Asset CDN prefix"),
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const DownloadArgsSchema = z.strictObject({
  ids: z.array(StoreItemIdSchema).min(1).describe(
    'Items whose assets to fetch, e.g. [{"appid": 1145360}]; at most `maxIds` (default 100) per run',
  ),
  assets: z.array(z.enum(ASSET_NAMES)).min(1).default(["header"]).describe("Asset names to download"),
  name: z.string().min(1).default("downloads").describe("Instance name for the download summary"),
  maxIds: z.number().int().positive().default(100).describe(
    "Most `ids` one run accepts (default 100). Every image is held in memory until the last is fetched, " +
      "so one run buffers up to `assets.length` images per id (roughly 0.1-0.5 MB for a header or capsule, " +
      "a few MB for library heroes and page backgrounds). Raise it deliberately for larger jobs, or split them",
  ),
}).superRefine((args, ctx) => {
  if (args.ids.length > args.maxIds) {
    ctx.addIssue({
      code: "too_big",
      origin: "array",
      maximum: args.maxIds,
      inclusive: true,
      path: ["ids"],
      input: args.ids,
      message: `${args.ids.length} ids exceeds maxIds (${args.maxIds}); raise maxIds or split the run`,
    });
  }
});
// `maxIds` is enforced by the schema, which swamp applies before `execute`; `execute` never reads it.
type DownloadArgs = z.infer<typeof DownloadArgsSchema>;

const EXT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};

/** Build the CDN URL for one asset filename. */
export function assetUrl(cdnBase: string, format: string, filename: string): string {
  if (!format.includes("${FILENAME}")) throw new Error(`asset_url_format has no \${FILENAME}: ${format}`);
  const base = cdnBase.endsWith("/") ? cdnBase : `${cdnBase}/`;
  return base + format.replace("${FILENAME}", filename);
}

/** Content type from the response header, else from the filename extension. */
export function imageContentType(header: string | null, filename: string): string {
  const fromHeader = header?.split(";")[0].trim();
  if (fromHeader && fromHeader !== "application/octet-stream") return fromHeader;
  const ext = filename.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  return EXT_TYPES[ext] ?? "application/octet-stream";
}

const definition = acceptGlobalArgs({
  type: "@aaddrick/steam-store/media",
  version: "2026.11.03.1",
  description: "Download Steam store-item images (header, capsules, library art) from the asset CDN",
  globalArguments: GlobalArgsSchema,
  resources: {
    downloads: {
      description: "What was downloaded, from where, and which requested assets the item does not have",
      schema: z.object({
        downloaded: z.array(z.object({
          id: z.record(z.string(), z.number()),
          asset: z.string(),
          url: z.string(),
          instance: z.string(),
          bytes: z.number().int().nonnegative(),
          contentType: z.string(),
        })),
        missing: z.array(z.object({ id: z.record(z.string(), z.number()), asset: z.string(), reason: z.string() })),
      }),
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  files: {
    asset: {
      description: "One downloaded image",
      contentType: "application/octet-stream",
      lifetime: "infinite",
      garbageCollection: 2,
    },
  },
  methods: {
    download: {
      description: "Resolve asset filenames via GetItems and download them from the CDN",
      arguments: DownloadArgsSchema,
      execute: async (
        args: Omit<DownloadArgs, "maxIds"> & { maxIds?: number } & HttpSeam,
        ctx: Ctx<GlobalArgs>,
      ): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        const http = httpOptions(args, ctx);
        ctx.logger.info("Downloading {assets} for {n} items", { assets: args.assets.join(", "), n: args.ids.length });
        const items = await fetchItems(g.baseUrl ?? API_BASE, args.ids, { include_assets: true }, g, http);
        const downloaded: Array<Record<string, unknown>> = [];
        const missing: Array<Record<string, unknown>> = [];
        // Fetch every asset before writing any file. A failure that is not a
        // per-asset 404/403 (retries exhausted, a 400, a cancel) then fails the
        // run with nothing written, instead of leaving image files that no
        // `downloads` summary describes.
        const fetched: Array<{ instance: string; type: string; bytes: Uint8Array }> = [];
        for (const [i, item] of items.entries()) {
          const id = args.ids[i] as Record<string, number>;
          const [kind, value] = Object.entries(id)[0];
          const assets = (item.assets ?? {}) as Record<string, unknown>;
          const format = typeof assets.asset_url_format === "string" ? assets.asset_url_format : null;
          for (const asset of args.assets) {
            const filename = assets[asset];
            if (item.success !== 1) {
              missing.push({ id, asset, reason: `item success ${item.success ?? "absent"}` });
            } else if (!format) {
              missing.push({ id, asset, reason: "no asset_url_format" });
            } else if (typeof filename !== "string" || filename === "") {
              missing.push({ id, asset, reason: "item has no such asset" });
            } else {
              const url = assetUrl(g.cdnBase, format, filename);
              let got: Awaited<ReturnType<typeof getBytes>>;
              try {
                got = await getBytes(url, http);
              } catch (err) {
                // The CDN does not have this file (403 is assumed to mean the same; unverified, see docs/api-notes.md):
                // the item lacks the asset, like an absent filename. Anything else fails the run.
                if (err instanceof SteamHttpError && (err.status === 404 || err.status === 403)) {
                  ctx.logger.warning("CDN has no {asset} for {kind} {value} (HTTP {status})", {
                    asset,
                    kind,
                    value,
                    status: err.status,
                  });
                  missing.push({ id, asset, reason: `CDN HTTP ${err.status}` });
                  continue;
                }
                throw err;
              }
              const type = imageContentType(got.contentType, filename);
              const instance = `${kind}-${value}-${asset}`;
              fetched.push({ instance, type, bytes: got.bytes });
              downloaded.push({ id, asset, url, instance, bytes: got.bytes.length, contentType: type });
            }
          }
        }
        const handles: Handle[] = [];
        for (const f of fetched) {
          handles.push(await ctx.createFileWriter("asset", f.instance, { contentType: f.type }).writeAll(f.bytes));
        }
        ctx.logger.info("Downloaded {n} assets; {m} requested assets missing", {
          n: downloaded.length,
          m: missing.length,
        });
        handles.push(await ctx.writeResource("downloads", args.name, { downloaded, missing }));
        return { dataHandles: handles };
      },
    },
  },
});

/** Behavior definition for store-item asset downloads. */
export const behavior = {
  ...definition,
  type: "@aaddrick/steam-store/media",
  version: "2026.11.03.1",
  methods: definition.methods,
};
