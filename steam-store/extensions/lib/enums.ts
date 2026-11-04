/**
 * Integer code tables and small value converters for Steam storefront data.
 *
 * Every table carries its verification level from the reference docs
 * (`docs/api-notes.md`). Values marked unverified are included because the
 * API returns them, not because their meaning was confirmed.
 *
 * @module
 */

/**
 * `platforms.steam_deck_compat_category`. Values 0–3 all observed live; the
 * names follow the reference script's mapping and were not checked against
 * store pages (unverified beyond that mapping).
 */
export const DECK_COMPAT: Readonly<Record<number, string>> = Object.freeze({
  0: "Unknown",
  1: "Unsupported",
  2: "Playable",
  3: "Verified",
});

/** Store item `type` (app type). Values confirmed per `type_filters` key; 12 seen but meaning unverified. */
export const APP_TYPE: Readonly<Record<number, string>> = Object.freeze({
  0: "game",
  1: "demo",
  2: "mod",
  4: "dlc",
  6: "software",
  8: "series",
  10: "hardware",
  11: "music",
});

/** Store item `item_type`. Each value confirmed by requesting its ID kind through GetItems. */
export const ITEM_TYPE: Readonly<Record<number, string>> = Object.freeze({
  0: "app",
  1: "package",
  2: "bundle",
  4: "tag",
  5: "creator",
});

/**
 * `reviews.summary_*.review_score` labels (english). Scores 1 and 2 were not
 * observed live (unverified). Score 0's label is not fixed ("No user reviews"
 * or "N user reviews") — compare the score, never the label.
 */
export const REVIEW_SCORE_LABELS: Readonly<Record<number, string>> = Object.freeze({
  0: "No user reviews",
  1: "Overwhelmingly Negative",
  2: "Very Negative",
  3: "Negative",
  4: "Mostly Negative",
  5: "Mixed",
  6: "Mostly Positive",
  7: "Positive",
  8: "Very Positive",
  9: "Overwhelmingly Positive",
});

/**
 * `content_descriptorids`. IDs 1–5 observed live; the names are Valve's
 * standard set from the store preferences page, not confirmed by any API
 * response (unverified).
 */
export const CONTENT_DESCRIPTORS: Readonly<Record<number, string>> = Object.freeze({
  1: "Some Nudity or Sexual Content",
  2: "Frequent Violence or Gore",
  3: "Adult Only Sexual Content",
  4: "Frequent Nudity or Sexual Content",
  5: "General Mature Content",
});

/** Steam EResult codes seen in these APIs. */
export const ERESULT = Object.freeze(
  {
    OK: 1,
    ACCESS_DENIED: 15,
    NO_MATCH: 42,
  } as const,
);

/**
 * Convert a Steam minor-units price (64-bit ints arrive as JSON strings) to a
 * two-decimal string. Returns `""` for absent values so "unknown" never reads
 * as "free".
 */
export function centsToDollars(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`Not a price in minor units: ${JSON.stringify(value)}`);
  return (n / 100).toFixed(2);
}

/** Parse a minor-units price into an integer, or `null` when absent. */
export function parseCents(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n)) throw new Error(`Not an integer price in minor units: ${JSON.stringify(value)}`);
  return n;
}

/** Unix seconds → ISO date (`YYYY-MM-DD`) in UTC, or `""` when absent. */
export function unixToUtcDate(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds === 0) return "";
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}
