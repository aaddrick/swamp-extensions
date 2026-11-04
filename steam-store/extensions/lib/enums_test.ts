import { assertEquals, assertThrows } from "@std/assert";
import { centsToDollars, DECK_COMPAT, parseCents, unixToUtcDate } from "./enums.ts";

Deno.test("centsToDollars formats minor units and keeps absence distinct from free", () => {
  assertEquals(centsToDollars("2499"), "24.99");
  assertEquals(centsToDollars("5"), "0.05");
  assertEquals(centsToDollars(0), "0.00");
  assertEquals(centsToDollars(undefined), "");
  assertEquals(centsToDollars(""), "");
  assertThrows(() => centsToDollars("abc"), Error, "Not a price in minor units");
});

Deno.test("parseCents parses 64-bit-as-string prices and rejects junk", () => {
  assertEquals(parseCents("1599"), 1599);
  assertEquals(parseCents(null), null);
  assertThrows(() => parseCents("15.5"), Error, "Not an integer price");
  assertThrows(() => parseCents(15.5), Error, "Not an integer price");
});

Deno.test("unixToUtcDate converts in UTC, not local time", () => {
  assertEquals(unixToUtcDate(1600353507), "2020-09-17");
  // The pair covers both sides of UTC: 23:30 UTC is already the next local day east of
  // UTC, and 00:30 UTC is still the previous local day west of UTC (e.g. America/New_York).
  // A local-time conversion fails one of them on any host that is not on UTC.
  assertEquals(unixToUtcDate(Date.UTC(2026, 2, 13, 23, 30) / 1000), "2026-03-13");
  assertEquals(unixToUtcDate(Date.UTC(2026, 2, 14, 0, 30) / 1000), "2026-03-14");
  assertEquals(unixToUtcDate(undefined), "");
  assertEquals(unixToUtcDate(0), "");
});

// Pins the reference script's guess: api-notes lists the steam_deck_compat_category names
// as unverified (not checked against store pages). Values 0–3 were observed live.
Deno.test("DECK_COMPAT covers 0–3", () => {
  assertEquals([0, 1, 2, 3].map((n) => DECK_COMPAT[n]), ["Unknown", "Unsupported", "Playable", "Verified"]);
});
