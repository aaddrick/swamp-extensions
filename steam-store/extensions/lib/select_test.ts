import { assertEquals, assertThrows } from "@std/assert";
import { createModelTestContext } from "@swamp-club/swamp-testing";
import { type Row, toRow } from "./rows.ts";
import { applyTagGroups, csvField, formatCell, project, selectRows, sortRows, toCsv } from "./select.ts";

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

Deno.test("sortRows: strings ascending by code unit, fed out of order", () => {
  const rows = [row(1, { name: "beta" }), row(2, { name: "Zeta" }), row(3, { name: "alpha" })];
  // Code-unit order: uppercase before lowercase.
  assertEquals(sortRows(rows, [["name", "asc"]]).map((r) => r.name), ["Zeta", "alpha", "beta"]);
  assertEquals(sortRows(rows, [["name", "desc"]]).map((r) => r.name), ["beta", "alpha", "Zeta"]);
});

Deno.test("sortRows: booleans sort false < true; desc puts true first, stable within a value", () => {
  const rows = [row(1, { mac: false }), row(2, { mac: true }), row(3, { mac: false }), row(4, { mac: true })];
  assertEquals(sortRows(rows, [["mac", "desc"]]).map((r) => r.appid), [2, 4, 1, 3]);
  assertEquals(sortRows(rows, [["mac", "asc"]]).map((r) => r.appid), [1, 3, 2, 4]);
});

Deno.test("sortRows: nulls sort last in ascending order too", () => {
  const rows = [row(1, { reviewCount: null }), row(2, { reviewCount: 50 }), row(3, { reviewCount: 7 })];
  assertEquals(sortRows(rows, [["reviewCount", "asc"]]).map((r) => r.appid), [3, 2, 1]);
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
  assertThrows(() => applyTagGroups(r, { name: [1] }, {}), Error, 'collides with existing row field "name"');
  // The generated `<group>Tags` field collides too, e.g. applying a group twice.
  const once = applyTagGroups(row(1), { adult: [1] }, {});
  assertThrows(() => applyTagGroups(once, { adultTags: [2] }, {}), Error, 'existing row field "adultTags"');
  assertThrows(() => applyTagGroups({ ...row(1), adultTags: [] }, { adult: [1] }, {}), Error, '"adultTags"');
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
  assertThrows(() => project([r], ["nope"]), Error, 'Column field "nope" is not a row field');
});

Deno.test("project: without columns, every field of the first row in row order", () => {
  const r = { appid: 7, name: "Seven", tagNames: ["A", "B"], mac: true, price: null };
  const { header, records } = project([r as unknown as Row], undefined);
  assertEquals(header, ["appid", "name", "tagNames", "mac", "price"]);
  assertEquals(records, [["7", "Seven", "A, B", "true", ""]]);
  assertEquals(project([], undefined), { header: [], records: [] });
});

Deno.test("CSV quotes commas, quotes and embedded newlines; CRLF records", () => {
  assertEquals(csvField('say "hi"'), '"say ""hi"""');
  assertEquals(csvField("a\nb"), '"a\nb"');
  // A lone CR is a line break too (RFC 4180), not only CRLF or LF.
  assertEquals(csvField("a\rb"), '"a\rb"');
  assertEquals(csvField("plain"), "plain");
  assertEquals(toCsv(["a", "b"], [["1, 2", "x"]]), 'a,b\r\n"1, 2",x\r\n');
});

Deno.test("CSV formula injection: string cells starting with = + - @ tab or CR get a leading quote", () => {
  const f = (v: unknown) => formatCell(v, ", ", ["true", "false"]);
  for (const lead of ["=", "+", "-", "@", "\t", "\r"]) {
    assertEquals(f(`${lead}HYPERLINK("http://x")`), `'${lead}HYPERLINK("http://x")`, JSON.stringify(lead));
  }
  // The character only matters at the start of the cell.
  assertEquals(f("Half-Life 2"), "Half-Life 2");
  assertEquals(f("a=b"), "a=b");
  assertEquals(f(" =1"), " =1");
  // A list is one cell: neutralised when the joined text starts with a trigger, elements after the first untouched.
  assertEquals(f(["@dev", "-pub"]), "'@dev, -pub");
  assertEquals(f(["Valve", "-pub"]), "Valve, -pub");
});

Deno.test("CSV formula injection: an empty string cell stays empty", () => {
  const f = (v: unknown) => formatCell(v, ", ", ["true", "false"]);
  // "" has no leading trigger: it must not become "'" (a visible stray quote in every empty cell).
  assertEquals([f(""), f([]), f(null), f(undefined)], ["", "", "", ""]);
});

Deno.test("CSV formula injection: boolean labels are not neutralised (pins current behavior)", () => {
  // The labels come from the `booleans` format option the operator configures, not from Steam data,
  // so a boolean cell is written exactly as configured, formula-like or not. Only third-party text
  // (string cells and joined lists) is neutralised. A boolean inside a list is part of a joined
  // list cell, so the list rule applies to it.
  const f = (v: unknown) => formatCell(v, ", ", ["=Yes", "-"]);
  assertEquals([f(true), f(false)], ["=Yes", "-"]);
  assertEquals(f([true, false]), "'=Yes, -");
  const { records } = project([{ appid: 1, mac: true, windows: false } as unknown as Row], undefined, {
    booleans: ["+1", "@no"],
  });
  assertEquals(records, [["1", "+1", "@no"]]);
});

Deno.test("CSV formula injection: numbers (negative too) are not neutralised, strings that look numeric are", () => {
  const f = (v: unknown) => formatCell(v, ", ", ["true", "false"]);
  assertEquals([f(-5), f(-0.5), f(5), f(0)], ["-5", "-0.5", "5", "0"]);
  assertEquals(f("-5"), "'-5");
  // End to end through project + toCsv: the neutralised cell is still RFC 4180 quoted where needed.
  const r = { appid: 1, name: '=cmd|" /C calc"!A0', discountPct: -5 } as unknown as Row;
  const { header, records } = project([r], undefined);
  assertEquals(toCsv(header, records), `appid,name,discountPct\r\n1,"'=cmd|"" /C calc""!A0",-5\r\n`);
});
