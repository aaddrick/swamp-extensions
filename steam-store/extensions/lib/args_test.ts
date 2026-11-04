/**
 * Steam silently ignores unknown `input_json` fields (api-notes: an unknown
 * `type_filters` key behaves like no filter), so a misspelt flag must be
 * rejected by our schema rather than passed through.
 */
import { assertEquals } from "@std/assert";
import { assertZodError } from "../../fixtures/helpers.ts";
import { DataRequestSchema, SCAN_DEFAULT_DATA_REQUEST, TypeFiltersSchema } from "./args.ts";

Deno.test("TypeFiltersSchema rejects an unknown key instead of stripping it", () => {
  // `include_gmaes` would otherwise vanish and the query would return every item type.
  assertZodError(() => TypeFiltersSchema.parse({ include_gmaes: true }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["include_gmaes"],
  });
  assertZodError(() => TypeFiltersSchema.parse({ include_games: true, games: true }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["games"],
  });
  assertEquals(TypeFiltersSchema.parse({ include_games: true }), { include_games: true });
});

Deno.test("DataRequestSchema rejects an unknown key instead of stripping it", () => {
  assertZodError(() => DataRequestSchema.parse({ include_review: true }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["include_review"],
  });
  assertZodError(() => DataRequestSchema.parse({ ...SCAN_DEFAULT_DATA_REQUEST, include_tags: true }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["include_tags"],
  });
  assertEquals(DataRequestSchema.parse(SCAN_DEFAULT_DATA_REQUEST), { ...SCAN_DEFAULT_DATA_REQUEST });
});

Deno.test("DataRequestSchema: include_tag_count is a non-negative integer, the rest are booleans", () => {
  assertZodError(() => DataRequestSchema.parse({ include_tag_count: true }), {
    code: "invalid_type",
    path: ["include_tag_count"],
  });
  assertZodError(() => DataRequestSchema.parse({ include_tag_count: -1 }), {
    code: "too_small",
    path: ["include_tag_count"],
  });
  assertZodError(() => DataRequestSchema.parse({ include_reviews: 1 }), {
    code: "invalid_type",
    path: ["include_reviews"],
  });
});
