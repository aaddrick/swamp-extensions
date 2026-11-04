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
import { API_BASE, CDN_BASE, getBytes } from "../../lib/steam.ts";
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
  ids: z.array(StoreItemIdSchema).min(1).describe('Items whose assets to fetch, e.g. [{"appid": 1145360}]'),
  assets: z.array(z.enum(ASSET_NAMES)).min(1).default(["header"]).describe("Asset names to download"),
  name: z.string().min(1).default("downloads").describe("Instance name for the download summary"),
});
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
      execute: async (args: DownloadArgs & HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        const g = ctx.globalArgs;
        const http = httpOptions(args, ctx);
        const items = await fetchItems(g.baseUrl ?? API_BASE, args.ids, { include_assets: true }, g, http);
        const handles: Handle[] = [];
        const downloaded: Array<Record<string, unknown>> = [];
        const missing: Array<Record<string, unknown>> = [];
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
              const { bytes, contentType } = await getBytes(url, http);
              const type = imageContentType(contentType, filename);
              const instance = `${kind}-${value}-${asset}`;
              handles.push(await ctx.createFileWriter("asset", instance, { contentType: type }).writeAll(bytes));
              downloaded.push({ id, asset, url, instance, bytes: bytes.length, contentType: type });
            }
          }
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
