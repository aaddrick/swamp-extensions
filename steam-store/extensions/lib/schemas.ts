/**
 * Zod schemas for Steam storefront responses and for the resources this
 * extension stores.
 *
 * Response schemas are loose objects: they type the fields the toolkit reads
 * and keep every other field, so stored data stays the raw API payload.
 * Protobuf-style JSON omits default values, so almost everything is optional.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** One review summary (`summary_filtered` or `summary_language_specific`). */
export const ReviewSummarySchema = z.looseObject({
  review_count: z.number().int().nonnegative().optional(),
  percent_positive: z.number().int().min(0).max(100).optional(),
  review_score: z.number().int().min(0).max(9).optional(),
  review_score_label: z.string().optional(),
});
/** A parsed review summary. */
export type ReviewSummary = z.infer<typeof ReviewSummarySchema>;

const NamedCreatorSchema = z.looseObject({ name: z.string() });

/** A purchase option (`best_purchase_option` / `purchase_options[]`). 64-bit cents arrive as strings. */
export const PurchaseOptionSchema = z.looseObject({
  packageid: z.number().int().optional(),
  bundleid: z.number().int().optional(),
  final_price_in_cents: z.string().optional(),
  original_price_in_cents: z.string().optional(),
  discount_pct: z.number().int().optional(),
});

/** A StoreItem as returned by Query and GetItems. Only the fields the toolkit reads are typed. */
export const StoreItemSchema = z.looseObject({
  item_type: z.number().int().optional(),
  id: z.number().int().optional(),
  success: z.number().int().optional(),
  visible: z.boolean().optional(),
  name: z.string().optional(),
  store_url_path: z.string().optional(),
  appid: z.number().int().optional(),
  type: z.number().int().optional(),
  is_free: z.boolean().optional(),
  is_early_access: z.boolean().optional(),
  is_coming_soon: z.boolean().optional(),
  content_descriptorids: z.array(z.number().int()).optional(),
  tagids: z.array(z.number().int()).optional(),
  tags: z.array(z.looseObject({ tagid: z.number().int(), weight: z.number().optional() })).optional(),
  reviews: z.looseObject({
    summary_filtered: ReviewSummarySchema.optional(),
    summary_language_specific: ReviewSummarySchema.optional(),
  }).optional(),
  basic_info: z.looseObject({
    short_description: z.string().optional(),
    developers: z.array(NamedCreatorSchema).optional(),
    publishers: z.array(NamedCreatorSchema).optional(),
  }).optional(),
  release: z.looseObject({
    steam_release_date: z.number().int().optional(),
    original_steam_release_date: z.number().int().optional(),
  }).optional(),
  platforms: z.looseObject({
    windows: z.boolean().optional(),
    mac: z.boolean().optional(),
    steamos_linux: z.boolean().optional(),
    steam_deck_compat_category: z.number().int().optional(),
  }).optional(),
  best_purchase_option: PurchaseOptionSchema.optional(),
  assets: z.looseObject({ asset_url_format: z.string().optional() }).optional(),
});
/** A parsed StoreItem. */
export type StoreItem = z.infer<typeof StoreItemSchema>;

/** The five ID kinds GetItems accepts (all verified live), exactly one key per object. */
export const StoreItemIdSchema = z.union([
  z.strictObject({ appid: z.number().int().positive() }),
  z.strictObject({ packageid: z.number().int().positive() }),
  z.strictObject({ bundleid: z.number().int().positive() }),
  z.strictObject({ tagid: z.number().int().positive() }),
  z.strictObject({ creatorid: z.number().int().positive() }),
]);
/** One GetItems ID object. */
export type StoreItemId = z.infer<typeof StoreItemIdSchema>;

/** `IStoreQueryService/Query` response (inside `.response`). */
export const QueryPageSchema = z.looseObject({
  metadata: z.looseObject({
    total_matching_records: z.number().int().nonnegative(),
    start: z.number().int().nonnegative().optional(),
    count: z.number().int().nonnegative().optional(),
  }),
  ids: z.array(z.record(z.string(), z.number().int())).optional(),
  store_items: z.array(StoreItemSchema).optional(),
});
/** A parsed Query page. */
export type QueryPage = z.infer<typeof QueryPageSchema>;

/** `IStoreService/GetTagList` response. The "unchanged" (and missing-language) response is `{}`. */
export const TagListResponseSchema = z.union([
  z.looseObject({
    version_hash: z.string(),
    tags: z.array(z.looseObject({ tagid: z.number().int(), name: z.string() })),
  }),
  z.strictObject({}),
]);
/** A parsed GetTagList response. */
export type TagListResponse = z.infer<typeof TagListResponseSchema>;

/** `IStoreBrowseService/GetItems` response. */
export const GetItemsResponseSchema = z.looseObject({
  store_items: z.array(StoreItemSchema).optional(),
});

/** `IStoreBrowseService/GetStoreCategories` response. */
export const CategoriesResponseSchema = z.looseObject({
  categories: z.array(z.looseObject({
    categoryid: z.number().int(),
    type: z.number().int().optional(),
    internal_name: z.string().optional(),
    display_name: z.string().optional(),
  })),
});

/** `ISteamUserStats/GetNumberOfCurrentPlayers` response. */
export const PlayersResponseSchema = z.looseObject({
  result: z.number().int(),
  player_count: z.number().int().nonnegative().optional(),
});

/** `store.steampowered.com/api/appdetails` response: keyed by appid string. Not wrapped in `.response`. */
export const AppDetailsResponseSchema = z.record(
  z.string(),
  z.looseObject({ success: z.boolean(), data: z.unknown().optional() }),
);

// ---------------------------------------------------------------- stored resources

/** Stored tag list: `{tagid: name}` plus the hash used for conditional refresh. */
export const TagListResourceSchema = z.object({
  versionHash: z.string(),
  language: z.string(),
  fetchedAt: z.iso.datetime(),
  count: z.number().int().nonnegative(),
  byId: z.record(z.string(), z.string()),
});
/** A stored tag list. */
export type TagListResource = z.infer<typeof TagListResourceSchema>;

/** Stored scan marker: what the sweep requested and how far it got. */
export const ScanMetaSchema = z.object({
  paramsHash: z.string(),
  params: z.record(z.string(), z.unknown()),
  startedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  totalMatchingRecords: z.number().int().nonnegative().nullable(),
  pages: z.number().int().nonnegative(),
  highWater: z.number().int().nonnegative().describe(
    "Highest page count any scan has written; bounds stale-page cleanup",
  ),
  uniqueItems: z.number().int().nonnegative(),
  complete: z.boolean(),
});
/** A stored scan marker. */
export type ScanMeta = z.infer<typeof ScanMetaSchema>;

/** One stored scan page: the raw page with `store_items` deduped and filtered, plus what was dropped. */
export const ScanPageSchema = z.object({
  page: z.number().int().nonnegative(),
  start: z.number().int().nonnegative(),
  metadata: QueryPageSchema.shape.metadata,
  store_items: z.array(StoreItemSchema),
  dropped: z.object({
    duplicate: z.number().int().nonnegative(),
    unsuccessful: z.number().int().nonnegative(),
    comingSoon: z.number().int().nonnegative(),
    noAppid: z.number().int().nonnegative(),
  }),
});
/** A stored scan page. */
export type ScanPage = z.infer<typeof ScanPageSchema>;
