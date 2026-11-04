/**
 * Steam silently ignores unknown `input_json` fields (api-notes: an unknown
 * `type_filters` key behaves like no filter), so a misspelt flag must be
 * rejected by our schema rather than passed through.
 */
import { assertEquals, assertThrows } from "@std/assert";
import { z } from "npm:zod@4";
import { DataRequestSchema, SCAN_DEFAULT_DATA_REQUEST, TypeFiltersSchema } from "./args.ts";

Deno.test("TypeFiltersSchema rejects an unknown key instead of stripping it", () => {
  // `include_gmaes` would otherwise vanish and the query would return every item type.
  assertThrows(() => TypeFiltersSchema.parse({ include_gmaes: true }), z.ZodError, "include_gmaes");
  assertThrows(() => TypeFiltersSchema.parse({ include_games: true, games: true }), z.ZodError, "games");
  assertEquals(TypeFiltersSchema.parse({ include_games: true }), { include_games: true });
});

Deno.test("DataRequestSchema rejects an unknown key instead of stripping it", () => {
  assertThrows(() => DataRequestSchema.parse({ include_review: true }), z.ZodError, "include_review");
  assertThrows(
    () => DataRequestSchema.parse({ ...SCAN_DEFAULT_DATA_REQUEST, include_tags: true }),
    z.ZodError,
    "include_tags",
  );
  assertEquals(DataRequestSchema.parse(SCAN_DEFAULT_DATA_REQUEST), { ...SCAN_DEFAULT_DATA_REQUEST });
});

Deno.test("DataRequestSchema: include_tag_count is a non-negative integer, the rest are booleans", () => {
  assertThrows(() => DataRequestSchema.parse({ include_tag_count: true }), z.ZodError);
  assertThrows(() => DataRequestSchema.parse({ include_tag_count: -1 }), z.ZodError);
  assertThrows(() => DataRequestSchema.parse({ include_reviews: 1 }), z.ZodError);
});
