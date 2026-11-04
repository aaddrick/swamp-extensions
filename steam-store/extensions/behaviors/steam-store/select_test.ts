import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { assertZodError, clone, fixture, fixtureResponse, type Rec, testContext } from "../../../fixtures/helpers.ts";
import { DROP, KEEP, PHANTOM } from "../../../fixtures/near-miss.ts";
import { behavior } from "./select.ts";

const tags = fixtureResponse<{ version_hash: string; tags: Array<{ tagid: number; name: string }> }>("taglist.json");
const byId = Object.fromEntries(tags.tags.map((t) => [String(t.tagid), t.name]));
const TAGLIST: Rec[] = [{
  name: "taglist",
  specName: "taglist",
  attributes: {
    versionHash: tags.version_hash,
    language: "english",
    fetchedAt: "2026-11-03T00:00:00.000Z",
    count: 446,
    byId,
  },
}];

function scan(pages: unknown[][], complete = true, metaPages = pages.length): Rec[] {
  return [
    {
      name: "scan-meta",
      specName: "scanMeta",
      attributes: {
        paramsHash: "h",
        params: {},
        startedAt: "2026-11-03T00:00:00.000Z",
        updatedAt: "2026-11-03T00:00:00.000Z",
        totalMatchingRecords: 99,
        pages: metaPages,
        highWater: pages.length,
        uniqueItems: 0,
        complete,
      },
    },
    ...pages.map((items, n) => ({
      name: `page-${String(n).padStart(4, "0")}`,
      specName: "page",
      attributes: {
        page: n,
        start: n * 10,
        metadata: { total_matching_records: 99 },
        store_items: items,
        dropped: { duplicate: 0, unsuccessful: 0, comingSoon: 0, noAppid: 0 },
      },
    })),
  ];
}

const ALL = [...KEEP, ...DROP];
const G = { catalog: "cat", taglist: "tags" };
const defaults = {
  tagGroups: {},
  sortBy: [] as Array<[string, "asc" | "desc"]>,
  csvBooleans: ["true", "false"] as [string, string],
  onError: "throw" as const,
  allowPartial: false,
  writeRows: true,
  name: "sel",
};

function run(args: Partial<typeof defaults> & { selector?: string; columns?: unknown[] }, data: Rec[]) {
  const t = testContext({ globalArgs: G, modelData: { cat: data, tags: TAGLIST } });
  // deno-lint-ignore no-explicit-any
  return { t, done: behavior.methods.select.execute({ ...defaults, ...args } as any, t.ctx) };
}

Deno.test("no selector: every successful item becomes a row, pages read in order", async () => {
  // Page records arrive in reverse (page 1 before page 0); output must follow page number.
  const [meta, ...pages] = scan([ALL.slice(6), ALL.slice(0, 6)]);
  const { t, done } = run({}, [meta, ...pages.reverse()]);
  await done;
  const [res] = t.getWrittenResources();
  const rows = res.data.rows as Array<{ appid: number }>;
  assertEquals(rows.map((r) => r.appid), [...ALL.slice(6), ...ALL.slice(0, 6)].map((i) => i.appid));
  // The rows resource is written under the `name` argument, recording that no selector was used.
  assertEquals([res.specName, res.name], ["rows", "sel"]);
  assertEquals([res.data.selector, res.data.tagGroups], [null, {}]);
});

Deno.test("no columns: the CSV has every row field, in row order, as header and cells", async () => {
  const { t, done } = run({ tagGroups: { adult: [12095] } }, scan([[KEEP[0]]]));
  await done;
  const [header, first, ...rest] = t.getWrittenFiles()[0].text!.split("\r\n");
  // Every Row field (lib/rows.ts order), then the tag group's two fields.
  assertEquals(
    header,
    "itemType,id,appid,name,type,isFree,isEarlyAccess,reviewScore,reviewScoreLabel,reviewCount,percentPositive," +
      "tagids,tagNames,contentDescriptorids,priceCents,originalPriceCents,discountPct,price,originalPrice," +
      "releaseTimestamp,releaseDate,developers,publishers,deckCompat,deckCompatLabel,windows,mac,linux," +
      "shortDescription,url,adult,adultTags",
  );
  // 9001 is query.json's Counter-Strike with appid/name/reviews/tags replaced (fixtures/near-miss.ts).
  assertStringIncludes(first, "0,9001,9001,keep: 1999 reviews (one under the bound),0,false,false,9,");
  assertStringIncludes(first, ",1999,97,");
  assertStringIncludes(first, ",https://store.steampowered.com/app/9001,false,");
  assertEquals(rest, [""]); // one record, then the trailing CRLF
});

Deno.test("selector is applied per row and only matches are written", async () => {
  const { t, done } = run({ selector: "reviewScore == 8" }, scan([ALL]));
  await done;
  const w = t.getWrittenResources()[0].data;
  assertEquals((w.rows as Array<{ appid: number }>).map((r) => r.appid), [9102, 9103]);
  assertEquals([w.count, w.scanned, w.source, w.sourceComplete], [2, ALL.length, "scan", true]);
});

Deno.test("a review-less item is excluded by a score selector, never written with a defaulted 0", async () => {
  const noReviews = DROP.find((i) => i.appid === 9108)!;
  // 9001 (score 9) shares the run, so the CSV has a real record and 9108's absence is meaningful.
  const { t, done } = run(
    { selector: "reviewScore == 9 || reviewScore == 0", columns: ["appid", "reviewScore"] },
    scan([[noReviews, KEEP[0]]]),
  );
  await done;
  const w = t.getWrittenResources()[0].data;
  assertEquals((w.rows as Array<{ appid: number }>).map((r) => r.appid), [9001]);
  assertEquals([w.count, w.scanned], [1, 2]);
  assertEquals(t.getWrittenFiles()[0].text, "appid,reviewScore\r\n9001,9\r\n");
});

Deno.test("tag groups add boolean and name fields by tagid", async () => {
  const { t, done } = run({ tagGroups: { sexual: [12095, 9130] }, selector: "sexual" }, scan([ALL]));
  await done;
  const w = t.getWrittenResources()[0].data;
  const rows = w.rows as Array<{ appid: number; sexualTags: string[] }>;
  assertEquals(rows.map((r) => r.appid), [9104, 9105]);
  assertEquals(rows.map((r) => r.sexualTags), [["Sexual Content"], ["Hentai"]]);
  // The resource records how the rows were selected.
  assertEquals([w.selector, w.tagGroups], ["sexual", { sexual: [12095, 9130] }]);
});

Deno.test("an incomplete scan is refused unless allowPartial; partial output is flagged", async () => {
  const data = scan([KEEP, DROP], false, 1);
  await assertRejects(() => run({}, data).done, Error, "incomplete");
  const { t, done } = run({ allowPartial: true }, data);
  await done;
  const w = t.getWrittenResources()[0].data;
  // Only pages the marker covers are read.
  assertEquals([w.count, w.sourceComplete], [KEEP.length, false]);
  const warnings = t.getLogsByLevel("warning");
  assertEquals(warnings.map((l) => [l.message, l.args]), [[
    "Reading an incomplete scan ({pages} pages); results are partial",
    [{ pages: 1 }],
  ]]);
});

Deno.test("a missing taglist or catalog is an error before anything is written", async () => {
  const t = testContext({ globalArgs: G, modelData: { cat: scan([ALL]) } });
  // deno-lint-ignore no-explicit-any
  await assertRejects(() => behavior.methods.select.execute(defaults as any, t.ctx), Error, "no stored tag list");
  const t2 = testContext({ globalArgs: { catalog: "nope" }, modelData: {} });
  // deno-lint-ignore no-explicit-any
  await assertRejects(() => behavior.methods.select.execute(defaults as any, t2.ctx), Error, "no stored data");
  assertEquals(
    [
      t.getWrittenResources().length,
      t.getWrittenFiles().length,
      t2.getWrittenResources().length,
      t2.getWrittenFiles().length,
    ],
    [0, 0, 0, 0],
  );
});

Deno.test("CSV uses the projection and quotes embedded newlines", async () => {
  const item = { ...KEEP[0], basic_info: { short_description: 'line one\nline "two"' } };
  const { t, done } = run({
    columns: ["appid", { field: "shortDescription", header: "short_description" }],
  }, scan([[item]]));
  await done;
  const csv = t.getWrittenFiles()[0].text!;
  assertEquals(csv, `appid,short_description\r\n9001,"line one\nline ""two"""\r\n`);
  assertStringIncludes(t.getWrittenFiles()[0].name, "sel-csv");
});

Deno.test("items data (GetItems) is a valid source too", async () => {
  const data: Rec[] = [{
    name: "items",
    specName: "items",
    attributes: { ids: [], dataRequest: {}, store_items: KEEP },
  }];
  const { t, done } = run({}, data);
  await done;
  assertEquals(t.getWrittenResources()[0].data.source, "items");
});

/** Run expecting a rejection; assert nothing was written. */
async function rejectsWritingNothing(
  args: Parameters<typeof run>[0],
  data: Rec[],
  fragment: string,
): Promise<void> {
  const { t, done } = run(args, data);
  await assertRejects(() => done, Error, fragment);
  assertEquals([t.getWrittenResources().length, t.getWrittenFiles().length], [0, 0]);
}

Deno.test("scan integrity: pages without a scan-meta marker are refused, nothing written", async () => {
  const [, ...pages] = scan([KEEP, DROP]);
  await rejectsWritingNothing({}, pages, "no scan-meta marker");
});

Deno.test("scan integrity: marker covering 3 pages with only 2 stored is refused, nothing written", async () => {
  await rejectsWritingNothing({}, scan([KEEP, DROP], true, 3), "covers 3 pages but 2 are stored");
  // Same data with allowPartial: a missing page is still refused (it is not an incomplete scan).
  await rejectsWritingNothing({ allowPartial: true }, scan([KEEP, DROP], true, 3), "covers 3 pages but 2 are stored");
});

Deno.test("scan integrity: a source with no page, query or items data is refused, nothing written", async () => {
  const data: Rec[] = [{ name: "other", specName: "somethingElse", attributes: { store_items: KEEP } }];
  await rejectsWritingNothing({}, data, "no page, query or items data");
});

Deno.test("items source: unsuccessful phantoms are dropped and duplicates written once", async () => {
  // The captured nonexistent-appid result (success 15, appid 0, empty name) ...
  const captured = fixture<{ response: { store_items: Array<{ success: number }> } }>("items.json")
    .response.store_items.find((i) => i.success === 15)!;
  // Records arrive out of name order (items-b first); items are read in record-name order.
  const data: Rec[] = [
    // ... and the same app again in a second request (another (item_type, id) duplicate).
    { name: "items-b", specName: "items", attributes: { store_items: [KEEP[0], KEEP[2], KEEP[1], KEEP[3]] } },
    { name: "items-a", specName: "items", attributes: { store_items: [captured, KEEP[0], PHANTOM, KEEP[1]] } },
  ];
  // PHANTOM carries a score-9 summary, so this selector would keep it if it got through.
  const { t, done } = run({ selector: "reviewScore == 9" }, data);
  await done;
  const w = t.getWrittenResources()[0].data;
  assertEquals((w.rows as Array<{ appid: number }>).map((r) => r.appid), [9001, 9002, 9003, 9004]);
  assertEquals([w.scanned, w.source], [4, "items,items"]);
  const csvLines = t.getWrittenFiles()[0].text!.split("\r\n");
  assertEquals(csvLines.length, 1 + 4 + 1); // header, 4 rows, trailing CRLF
});

Deno.test("dedupe key is (item_type, id): an app and a package sharing id 7 are both kept", async () => {
  // The captured package (item_type 1, id 7, no appid) from items.json ...
  const pkg = fixture<{ response: { store_items: Array<{ item_type?: number }> } }>("items.json")
    .response.store_items.find((i) => i.item_type === 1)!;
  // ... and an app with the same id: a near-miss keeper with only appid/id changed.
  const app = { ...clone(KEEP[0]), appid: 7, id: 7 };
  const data: Rec[] = [{ name: "items", specName: "items", attributes: { store_items: [pkg, app] } }];
  const { t, done } = run({ columns: ["itemType", "id", "appid"] }, data);
  await done;
  const rows = t.getWrittenResources()[0].data.rows as Array<{ itemType: number; id: number }>;
  assertEquals(rows.map((r) => [r.itemType, r.id]), [[1, 7], [0, 7]]);
  assertEquals(t.getWrittenFiles()[0].text, "itemType,id,appid\r\n1,7,\r\n0,7,7\r\n");
});

Deno.test("select args are strict: a misspelt key is rejected, not stripped", () => {
  const schema = behavior.methods.select.arguments;
  // `selecter` would otherwise be dropped silently and every row kept.
  assertZodError(() => schema.parse({ selecter: "reviewScore == 9" }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["selecter"],
  });
  // Column objects are strict too: `heder` is not `header`.
  assertZodError(() => schema.parse({ columns: [{ field: "appid", heder: "id" }] }), {
    code: "unrecognized_keys",
    path: ["columns", 0],
    keys: ["heder"],
  });
  // The correctly spelt arguments parse.
  assertEquals(schema.parse({ selector: "reviewScore == 9" }).selector, "reviewScore == 9");
  assertEquals(schema.parse({ columns: [{ field: "appid", header: "id" }] }).columns, [{
    field: "appid",
    header: "id",
  }]);
});

Deno.test("onError reaches the selector: exclude drops and records, include keeps and records", async () => {
  const noReviews = DROP.find((i) => i.appid === 9108)!;
  // reviewCount is null for 9108: `null < 2000` is a CEL overload error.
  const data = scan([[KEEP[0], noReviews]]);
  await rejectsWritingNothing({ selector: "reviewCount < 2000" }, data, "appid 9108");

  const ex = run({ selector: "reviewCount < 2000", onError: "exclude" as "throw" }, data);
  await ex.done;
  const we = ex.t.getWrittenResources()[0].data;
  assertEquals((we.rows as Array<{ appid: number }>).map((r) => r.appid), [9001]);
  const errs = we.errors as Array<{ appid: unknown; id: unknown; message: string }>;
  assertEquals(errs.map((e) => [e.appid, e.id]), [[9108, 9108]]);
  assertStringIncludes(errs[0].message, "overload");

  const inc = run({ selector: "reviewCount < 2000", onError: "include" as "throw" }, data);
  await inc.done;
  const wi = inc.t.getWrittenResources()[0].data;
  assertEquals((wi.rows as Array<{ appid: number }>).map((r) => r.appid), [9001, 9108]);
  assertEquals((wi.errors as Array<{ appid: unknown }>).map((e) => e.appid), [9108]);
});

Deno.test("writeRows false: the CSV is written but no rows resource", async () => {
  const { t, done } = run({ writeRows: false, selector: "reviewScore == 8", columns: ["appid"] }, scan([ALL]));
  await done;
  assertEquals(t.getWrittenResources().length, 0);
  const files = t.getWrittenFiles();
  assertEquals(files.length, 1);
  assertEquals(files[0].text, "appid\r\n9102\r\n9103\r\n");
});

Deno.test("a malformed selector fails the run before anything is written", async () => {
  // The CEL parser's ParseError (an Error subclass) is not caught or rewrapped.
  await rejectsWritingNothing({ selector: "reviewScore ==" }, scan([ALL]), "Unexpected token");
});

Deno.test("logs what it selects from on entry, then what it selected", async () => {
  const { t, done } = run({ selector: "reviewScore == 8" }, scan([ALL]));
  await done;
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    [
      "Selecting rows from {catalog} (taglist {taglist}, selector {selector})",
      [{ catalog: "cat", taglist: "tags", selector: "reviewScore == 8" }],
    ],
    ["Selected {kept} of {total} rows from {source}{pages}", [{
      kept: 2,
      total: ALL.length,
      source: "scan",
      pages: " (1 pages)",
    }]],
  ]);
});

Deno.test("CSV neutralises a formula-like game name; numeric cells are left alone", async () => {
  // A third-party name starting with "=" (hand-edited from the captured near-miss item).
  const item = { ...KEEP[0], name: '=HYPERLINK("http://evil.example","x")' };
  const { t, done } = run({ columns: ["appid", "name", "reviewCount"] }, scan([[item]]));
  await done;
  assertEquals(
    t.getWrittenFiles()[0].text!,
    `appid,name,reviewCount\r\n9001,"'=HYPERLINK(""http://evil.example"",""x"")",1999\r\n`,
  );
  // The rows resource keeps the name as Steam returned it; only the CSV cell is neutralised.
  assertEquals((t.getWrittenResources()[0].data.rows as Array<{ name: string }>)[0].name, item.name);
});
