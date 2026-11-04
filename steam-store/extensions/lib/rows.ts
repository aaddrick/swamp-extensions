/**
 * Flatten a StoreItem into a CEL-friendly row.
 *
 * Pure: no I/O, no defaults that could pass for data. A field the API did not
 * return becomes `null` (scalars) or `[]` (lists) — never a made-up `0` — so a
 * selector such as `reviewScore == 9` cannot match an item whose reviews were
 * not read. The only absence-means-false fields are the platform flags, which
 * is how the API encodes "unsupported".
 *
 * Tag handling is language-independent: `tagids` is the single source for
 * names and tag groups, and names are looked up by ID, never by splitting a
 * joined string.
 *
 * @module
 */
import { centsToDollars, DECK_COMPAT, parseCents, REVIEW_SCORE_LABELS, unixToUtcDate } from "./enums.ts";
import type { StoreItem } from "./schemas.ts";

/** A flattened store item. All keys are always present. */
export interface Row {
  [key: string]: unknown;
  itemType: number | null;
  id: number | null;
  appid: number | null;
  name: string;
  type: number | null;
  isFree: boolean;
  isEarlyAccess: boolean;
  reviewScore: number | null;
  reviewScoreLabel: string | null;
  reviewCount: number | null;
  percentPositive: number | null;
  tagids: number[];
  tagNames: string[];
  contentDescriptorids: number[];
  priceCents: number | null;
  originalPriceCents: number | null;
  discountPct: number | null;
  price: string;
  originalPrice: string;
  releaseTimestamp: number | null;
  releaseDate: string;
  developers: string[];
  publishers: string[];
  deckCompat: number | null;
  deckCompatLabel: string;
  windows: boolean;
  mac: boolean;
  linux: boolean;
  shortDescription: string;
  url: string;
}

/** Tag ID → display name. A missing ID is rendered as its number. */
export type TagNames = Readonly<Record<string, string>>;

/** The tag IDs of an item, most-voted first: `tags[].tagid`, else `tagids`. */
export function itemTagids(item: StoreItem): number[] {
  if (item.tags && item.tags.length > 0) return item.tags.map((t) => t.tagid);
  return [...(item.tagids ?? [])];
}

/** Map tag IDs to names through a tag list. */
export function tagNamesFor(tagids: readonly number[], names: TagNames): string[] {
  return tagids.map((id) => names[String(id)] ?? String(id));
}

/** Store page URL: `app/<appid>` for apps, otherwise the item's `store_url_path`. */
function storeUrl(item: StoreItem): string {
  if ((item.item_type ?? 0) === 0 && item.appid) return `https://store.steampowered.com/app/${item.appid}`;
  if (item.store_url_path) return `https://store.steampowered.com/${item.store_url_path}`;
  return "";
}

/** Flatten one StoreItem. `tagNames` may be empty (names then fall back to IDs). */
export function toRow(item: StoreItem, tagNames: TagNames = {}): Row {
  const summary = item.reviews?.summary_filtered;
  const info = item.basic_info;
  const plat = item.platforms;
  const buy = item.best_purchase_option;
  const tagids = itemTagids(item);
  const isFree = item.is_free === true;
  const releaseTimestamp = item.release?.steam_release_date ?? null;
  const deckCompat = plat?.steam_deck_compat_category ?? null;
  const reviewScore = summary?.review_score ?? (summary ? 0 : null);

  let priceCents: number | null;
  let originalPriceCents: number | null;
  let discountPct: number | null;
  if (isFree) {
    priceCents = 0;
    originalPriceCents = null;
    discountPct = null;
  } else {
    priceCents = parseCents(buy?.final_price_in_cents);
    originalPriceCents = parseCents(buy?.original_price_in_cents);
    discountPct = buy?.discount_pct ?? null;
  }

  return {
    itemType: item.item_type ?? null,
    id: item.id ?? null,
    appid: item.appid ?? null,
    name: item.name ?? "",
    type: item.type ?? null,
    isFree,
    isEarlyAccess: item.is_early_access === true,
    // A present summary with the score omitted is protobuf for score 0 ("no user reviews");
    // an absent summary means reviews were not requested or not returned: null.
    reviewScore,
    reviewScoreLabel: summary?.review_score_label ?? (reviewScore === null ? null : REVIEW_SCORE_LABELS[reviewScore]),
    reviewCount: summary ? summary.review_count ?? 0 : null,
    percentPositive: summary ? summary.percent_positive ?? 0 : null,
    tagids,
    tagNames: tagNamesFor(tagids, tagNames),
    contentDescriptorids: [...(item.content_descriptorids ?? [])],
    priceCents,
    originalPriceCents,
    discountPct,
    price: isFree ? "0.00" : centsToDollars(buy?.final_price_in_cents),
    originalPrice: isFree ? "" : centsToDollars(buy?.original_price_in_cents),
    releaseTimestamp,
    releaseDate: unixToUtcDate(releaseTimestamp),
    developers: (info?.developers ?? []).map((d) => d.name),
    publishers: (info?.publishers ?? []).map((p) => p.name),
    deckCompat,
    deckCompatLabel: deckCompat === null ? "" : DECK_COMPAT[deckCompat] ?? "",
    windows: plat?.windows === true,
    mac: plat?.mac === true,
    linux: plat?.steamos_linux === true,
    shortDescription: info?.short_description ?? "",
    url: storeUrl(item),
  };
}
