// Offline tests for the live suite's drift comparison. Runs under `deno task test`
// (no network): the live suite's drift check is only worth something if it reds.
import { assertEquals, assertThrows } from "@std/assert";
import { fixtureResponse } from "../fixtures/helpers.ts";
import { compareShapes, formatDrift, shapeOf } from "./drift.ts";

Deno.test("drift: shapeOf collapses array elements and records every type seen", () => {
  const s = shapeOf({ a: [{ b: 1 }, { b: "x" }], c: null });
  assertEquals([...s.keys()], ["$", "a", "a[]", "a[].b", "c"]);
  assertEquals([...s.get("a[].b")!].sort(), ["number", "string"]);
  assertEquals([...s.get("c")!], ["null"]);
});

Deno.test("drift: identical structure with different values is clean", () => {
  const r = compareShapes({ n: 1, s: "a", l: [1, 2] }, { n: 999, s: "zzz", l: [] }, { required: ["n", "s"] });
  assertEquals(r.failures, []);
  // `l[]` absent live (empty list) is only a warning.
  assertEquals(r.warnings, ["captured field l[] absent live"]);
});

Deno.test("drift: a required field that disappears fails", () => {
  const r = compareShapes({ result: 1, player_count: 5 }, { result: 1 }, { required: ["result", "player_count"] });
  assertEquals(r.failures, ["missing required field player_count (captured: number)"]);
});

Deno.test("drift: a required field the capture lacks is a rule error, not a pass", () => {
  assertThrows(() => compareShapes({ a: 1 }, { a: 1, b: 2 }, { required: ["b"] }), Error, "drift rule error");
});

Deno.test("drift: a typed field that changes type fails; untyped is a warning", () => {
  const r = compareShapes(
    { price: "2499", note: 1 },
    { price: 2499, note: "x" },
    { typed: ["price"] },
  );
  assertEquals(r.failures, ["type of price changed: captured string, live number"]);
  assertEquals(r.warnings, ["type of note changed: captured number, live string"]);
});

Deno.test("drift: a typed field that is absent is only a warning (Steam omits defaults)", () => {
  const r = compareShapes({ discount_pct: 10 }, {}, { typed: ["discount_pct"] });
  assertEquals(r.failures, []);
  assertEquals(r.warnings, ["captured field discount_pct absent live"]);
});

Deno.test("drift: new live fields are warnings, never failures", () => {
  const r = compareShapes({ a: 1 }, { a: 1, b: { c: true } }, { required: ["a"] });
  assertEquals(r.failures, []);
  assertEquals(r.warnings, ["new field b (object)", "new field b.c (boolean)"]);
});

Deno.test("drift: a captured fixture compared with itself is clean", () => {
  const items = fixtureResponse("items.json");
  const r = compareShapes(items, structuredClone(items), { required: ["store_items[].success"] });
  assertEquals(r, { failures: [], warnings: [] });
});

Deno.test("drift: formatDrift lists failures before warnings", () => {
  const text = formatDrift("x", { failures: ["f1"], warnings: ["w1"] });
  assertEquals(text, "drift x: 1 failure(s), 1 warning(s)\n  FAIL f1\n  warn w1");
});
