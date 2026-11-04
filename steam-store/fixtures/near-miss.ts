/**
 * Near-miss store items, each one unit from a cutoff of the find-op-games
 * criteria. Every item is cloned from a real captured StoreItem (appid 10
 * from `query.json`), so the real parser and row builder handle them.
 * `make()` always replaces `appid`, `id`, `name`, the review summary (or
 * deletes `reviews`), `tagids` and `tags` (weights synthesised), and deletes
 * `content_descriptorids` unless descriptors are given. Every other field is
 * the captured item's.
 *
 * @module
 */
import { clone, fixtureResponse } from "./helpers.ts";

type Item = Record<string, unknown> & { appid: number };

const BASE: Item = (fixtureResponse<{ store_items: Item[] }>("query.json")).store_items[0];

function make(
  appid: number,
  name: string,
  over: {
    score?: number;
    count?: number;
    pct?: number;
    tagids?: number[];
    descriptors?: number[];
    noReviews?: boolean;
  },
): Item {
  const item = clone(BASE);
  item.appid = appid;
  item.id = appid;
  item.name = name;
  if (over.noReviews) {
    delete item.reviews;
  } else {
    item.reviews = {
      summary_filtered: {
        review_count: over.count ?? 1000,
        percent_positive: over.pct ?? 97,
        review_score: over.score ?? 9,
        review_score_label: "label is localised; never matched",
      },
    };
  }
  const tagids = over.tagids ?? [19, 1663];
  item.tagids = tagids;
  item.tags = tagids.map((tagid, i) => ({ tagid, weight: 100 - i }));
  if (over.descriptors) item.content_descriptorids = over.descriptors;
  else delete item.content_descriptorids;
  return item;
}

/** Items the OP criteria must keep (maxReviews 2000). */
export const KEEP: Item[] = [
  make(9001, "keep: 1999 reviews (one under the bound)", { count: 1999 }),
  make(9002, "keep: Nudity tag only (6650 is not filtered)", { tagids: [19, 6650] }),
  make(9003, "keep: descriptor 1 only", { descriptors: [1, 2] }),
  make(9004, "keep: 500 reviews at 95%", { count: 500, pct: 95 }),
];

/** Items the OP criteria must drop, keyed by the rule that drops them. */
export const DROP: Item[] = [
  make(9101, "drop: 2000 reviews (bound is exclusive)", { count: 2000 }),
  make(9102, "drop: score 8", { score: 8, count: 1000, pct: 94 }),
  // Distinguishes score-based selection from a percent-based reimplementation:
  // 95% with 400 reviews is "Very Positive" (score 8) on Steam.
  make(9103, "drop: 95% at 400 reviews is score 8", { score: 8, count: 400, pct: 95 }),
  make(9104, "drop: Sexual Content tag", { tagids: [19, 12095] }),
  make(9105, "drop: Hentai tag", { tagids: [9130] }),
  make(9106, "drop: descriptor 3", { descriptors: [3] }),
  make(9107, "drop: descriptor 4", { descriptors: [2, 4] }),
  make(9108, "drop: no review summary (never a defaulted 0)", { noReviews: true }),
];

/** Appids of {@link KEEP}. */
export const KEEP_IDS: number[] = KEEP.map((i) => i.appid);

/**
 * A GetItems "no such app" result shaped like the captured one in
 * `items.json` (`success: 15`, `appid: 0`, `name: ""`, `visible: false`,
 * `store_url_path: "app/0/"`), but cloned from the first keeper so it still
 * carries a score-9 review summary. A selector alone would keep it; only the
 * success filter drops it.
 */
export const PHANTOM: Item = (() => {
  const item = clone(KEEP[0]);
  item.success = 15;
  item.appid = 0;
  item.id = 999999998;
  item.name = "";
  item.visible = false;
  item.store_url_path = "app/0/";
  return item;
})();
