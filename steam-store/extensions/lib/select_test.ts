import { assertEquals, assertThrows } from "@std/assert";
import { createModelTestContext } from "@swamp-club/swamp-testing";
import { type Row, toRow } from "./rows.ts";
import { applyTagGroups, csvField, project, selectRows, sortRows, toCsv } from "./select.ts";

const cel = createModelTestContext().context.createCelEnvironment();
const pred = (expr: string) => {
  const fn = cel.parse(expr);
  return (row: Row) => fn(row);
};

function row(appid: number, over: Partial<Row> = {}): Row {
  return { ...toRow({ appid, id: appid, success: 1, name: `app ${appid}` }), ...over };
}

Deno.test("returns unfiltered rows when no selector is given", () => {
  const rows = [row(1), row(2)];
  assertEquals(selectRows(rows, null).kept.map((r) => r.appid), [1, 2]);
});

Deno.test("applies the selector: rows that do not match are dropped", () => {
  const rows = [row(1, { reviewScore: 9 }), row(2, { reviewScore: 8 }), row(3, { reviewScore: 9 })];
  assertEquals(selectRows(rows, pred("reviewScore == 9")).kept.map((r) => r.appid), [1, 3]);
});

Deno.test("selector errors: throw by default, or exclude / include with the error recorded", () => {
  const rows = [row(1, { reviewCount: 5 }), row(2)]; // row 2 has reviewCount null
  const p = pred("reviewCount < 10");
  assertThrows(() => selectRows(rows, p), Error, "appid 2");
  const ex = selectRows(rows, p, "exclude");
  assertEquals([ex.kept.map((r) => r.appid), ex.errors.map((e) => e.appid)], [[1], [2]]);
  const inc = selectRows(rows, p, "include");
  assertEquals(inc.kept.map((r) => r.appid), [1, 2]);
});

Deno.test("a non-boolean selector result is an error, not truthiness", () => {
  assertThrows(() => selectRows([row(1, { reviewCount: 3 })], pred("reviewCount")), Error, "expected bool");
});

Deno.test("sortRows: stable multi-key, desc, nulls last", () => {
  const rows = [
    row(1, { percentPositive: 97, reviewCount: 600 }),
    row(2, { percentPositive: 99, reviewCount: 600 }),
    row(3, { percentPositive: 97, reviewCount: 900 }),
    row(4, { percentPositive: null, reviewCount: 999 }),
    row(5, { percentPositive: 97, reviewCount: 600 }),
  ];
  const out = sortRows(rows, [["percentPositive", "desc"], ["reviewCount", "desc"]]);
  assertEquals(out.map((r) => r.appid), [2, 3, 1, 5, 4]);
  assertThrows(() => sortRows(rows, [["percent", "desc"]]), Error, "not a row field");
});

Deno.test("applyTagGroups adds a boolean and matched names, by tagid", () => {
  const r = row(1, { tagids: [19, 12095, 84] });
  const out = applyTagGroups(r, { sexual: [12095, 9130], nonGame: [84] }, { "84": "Design, Illustration" });
  assertEquals([out.sexual, out.sexualTags, out.nonGame, out.nonGameTags], [
    true,
    ["12095"],
    true,
    ["Design, Illustration"],
  ]);
  assertThrows(() => applyTagGroups(r, { name: [1] }, {}), Error, "collides");
});

Deno.test("applyTagGroups: a group with no matching tagids is false with no names", () => {
  const r = row(1, { tagids: [19, 6650] });
  const out = applyTagGroups(r, { sexual: [12095, 9130], empty: [] }, { "6650": "Nudity" });
  assertEquals([out.sexual, out.sexualTags, out.empty, out.emptyTags], [false, [], false, []]);
  // The input row is not mutated.
  assertEquals("sexual" in r, false);
});

Deno.test("project: header overrides, list joins, boolean text", () => {
  const r = row(1, { developers: ["A", "B"], windows: true, mac: false });
  const { header, records } = project([r], [
    "appid",
    { field: "developers", join: "; " },
    { field: "windows", header: "win" },
    "mac",
  ], { booleans: ["True", "False"] });
  assertEquals(header, ["appid", "developers", "win", "mac"]);
  assertEquals(records, [["1", "A; B", "True", "False"]]);
  assertThrows(() => project([r], ["nope"]), Error, "not a row field");
});

Deno.test("CSV quotes commas, quotes and embedded newlines; CRLF records", () => {
  assertEquals(csvField('say "hi"'), '"say ""hi"""');
  assertEquals(csvField("a\nb"), '"a\nb"');
  assertEquals(toCsv(["a", "b"], [["1, 2", "x"]]), 'a,b\r\n"1, 2",x\r\n');
});
