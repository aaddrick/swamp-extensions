/**
 * Argument schemas shared by several behaviors.
 *
 * Steam silently ignores unknown `input_json` fields (an unknown
 * `type_filters` key behaves like no filter at all), so these schemas are
 * strict: a misspelt flag fails validation instead of quietly changing the
 * query. Keys use the API's own snake_case names.
 *
 * @module
 */
import { z } from "npm:zod@4";

/**
 * `data_request` flags, shared by Query and GetItems. All booleans except
 * `include_tag_count` (top-N tags). Cost notes from live observation:
 * the six flags in {@link SCAN_DEFAULT_DATA_REQUEST} produce ~2.9 MB per
 * 1000-item page; `include_full_description`, `include_screenshots`,
 * `include_trailers` and `include_included_items` add large per-item blocks.
 */
export const DataRequestSchema = z.strictObject({
  include_assets: z.boolean().optional().describe("Adds `assets` (CDN filenames + `asset_url_format`)"),
  include_release: z.boolean().optional().describe("Adds `release` (Unix release timestamps)"),
  include_platforms: z.boolean().optional().describe("Adds `platforms` (OS flags, Steam Deck category, VR)"),
  include_all_purchase_options: z.boolean().optional().describe("Adds `purchase_options[]`"),
  include_screenshots: z.boolean().optional().describe("Adds `screenshots` (large)"),
  include_trailers: z.boolean().optional().describe("Adds `trailers` (large)"),
  include_ratings: z.boolean().optional().describe("Adds `game_rating`"),
  include_tag_count: z.number().int().min(0).optional().describe("Adds the top N `tags[]` and `tagids[]`"),
  include_reviews: z.boolean().optional().describe("Adds `reviews.summary_filtered` / `summary_language_specific`"),
  include_basic_info: z.boolean().optional().describe("Adds `basic_info` (description, developers, publishers)"),
  include_supported_languages: z.boolean().optional().describe("Adds `supported_languages[]`"),
  include_full_description: z.boolean().optional().describe("Adds `full_description_bbcode` (large)"),
  include_included_items: z.boolean().optional().describe("Adds `included_items` (nested StoreItems, large)"),
  include_links: z.boolean().optional().describe("Adds `links[]`"),
});
/** A `data_request` object. */
export type DataRequest = z.infer<typeof DataRequestSchema>;

/** Query `type_filters`. With none set, every item type is returned. */
export const TypeFiltersSchema = z.strictObject({
  include_apps: z.boolean().optional(),
  include_packages: z.boolean().optional(),
  include_bundles: z.boolean().optional(),
  include_games: z.boolean().optional(),
  include_demos: z.boolean().optional(),
  include_mods: z.boolean().optional(),
  include_dlc: z.boolean().optional(),
  include_software: z.boolean().optional(),
  include_videos: z.boolean().optional().describe(
    "Accepted but observed as a no-op: same total as an unfiltered query",
  ),
  include_hardware: z.boolean().optional(),
  include_series: z.boolean().optional(),
  include_music: z.boolean().optional(),
});
/** A `type_filters` object. */
export type TypeFilters = z.infer<typeof TypeFiltersSchema>;

/**
 * Default `data_request` for a full catalog sweep: reviews, basic info, top
 * 20 tags, purchase options, release dates and platforms.
 */
export const SCAN_DEFAULT_DATA_REQUEST: DataRequest = Object.freeze({
  include_reviews: true,
  include_basic_info: true,
  include_tag_count: 20,
  include_all_purchase_options: true,
  include_release: true,
  include_platforms: true,
});

/** Optional base-URL override, used as a test seam and for proxies. */
export const BaseUrlSchema = z.url().optional().describe("Override the API host (test seam / proxy)");

/**
 * Make a behavior's strict method-argument schemas work under swamp.
 *
 * swamp (verified with 20261025.010734.0, 2026-11-03) validates a method's
 * arguments against the method's schema with the definition's global
 * arguments merged in, defaults included. A `z.strictObject` method schema
 * therefore rejects every run whose globals are non-empty ("Method arguments
 * validation failed: Unrecognized keys: \"language\", \"countryCode\""), which
 * is every behavior here except `players`. Found by the live smoke workflow;
 * the offline suite calls `execute` directly and could not see it.
 *
 * Adding the global keys to the method schema is not an option: swamp routes
 * `--input` keys by the method schema's shape first, so `--input language=x`
 * would stop reaching the global argument. Instead each strict method schema
 * is replaced by a loose object with the same shape plus a check that rejects
 * any key that is neither a method nor a global argument. The shape (and so
 * swamp's input routing) is unchanged, a typo'd key still fails validation,
 * and global keys pass through. They may then appear on `args`; behaviors
 * read globals from `context.globalArgs` only.
 *
 * Only schemas that are strict are rewritten, so a method whose schema is a
 * plain `z.object` keeps stripping unknown keys as before. Object-level
 * refinements on a strict schema are kept.
 */
export function acceptGlobalArgs<B extends { globalArguments: z.ZodObject; methods: Record<string, unknown> }>(
  behavior: B,
): B {
  const globalKeys = Object.keys(behavior.globalArguments.shape);
  for (const method of Object.values(behavior.methods) as Array<{ arguments: z.ZodObject }>) {
    method.arguments = tolerateGlobalKeys(method.arguments, globalKeys);
  }
  return behavior;
}

/** Whether a Zod object rejects unknown keys (`z.strictObject`). */
export function isStrictObject(schema: z.ZodObject): boolean {
  const catchall = schema._zod.def.catchall;
  return catchall !== undefined && catchall._zod.def.type === "never";
}

/**
 * A strict object schema that also accepts `globalKeys` (see
 * {@link acceptGlobalArgs}). Non-strict schemas are returned unchanged.
 */
export function tolerateGlobalKeys(schema: z.ZodObject, globalKeys: readonly string[]): z.ZodObject {
  if (!isStrictObject(schema)) return schema;
  const known = new Set([...Object.keys(schema.shape), ...globalKeys]);
  // Object-level checks (`.refine` / `.superRefine` on the strict schema, such as media's `maxIds` cap)
  // live on the schema, not its shape, so they are carried over explicitly or they would be lost.
  const checks = (schema._zod.def.checks ?? []) as unknown as z.core.$ZodCheck<Record<string, unknown>>[];
  // The unknown-key check runs first, and its issue does not abort (`continue: true`): a carried check
  // that aborts (`.refine(fn, { abort: true })`) would otherwise skip it and hide a misspelt key.
  const unknownKeys = (ctx: z.core.ParsePayload<Record<string, unknown>>) => {
    const extra = Object.keys(ctx.value).filter((k) => !known.has(k));
    if (extra.length > 0) ctx.issues.push({ code: "unrecognized_keys", keys: extra, input: ctx.value, continue: true });
  };
  return z.looseObject(schema.shape).check(unknownKeys, ...checks);
}
