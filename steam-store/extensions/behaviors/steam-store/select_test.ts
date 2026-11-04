import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { fixtureResponse, type Rec, testContext } from "../../../fixtures/helpers.ts";
import { DROP, KEEP } from "../../../fixtures/near-miss.ts";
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
  const { t, done } = run({}, scan([ALL.slice(6), ALL.slice(0, 6)]));
  await done;
  const rows = t.getWrittenResources()[0].data.rows as Array<{ appid: number }>;
  assertEquals(rows.map((r) => r.appid), [...ALL.slice(6), ...ALL.slice(0, 6)].map((i) => i.appid));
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
  const { t, done } = run({ selector: "reviewScore == 9 || reviewScore == 0" }, scan([[noReviews]]));
  await done;
  assertEquals(t.getWrittenResources()[0].data.rows, []);
  const csv = t.getWrittenFiles()[0].text!;
  assertEquals(csv.includes("9108"), false);
});

Deno.test("tag groups add boolean and name fields by tagid", async () => {
  const { t, done } = run({ tagGroups: { sexual: [12095, 9130] }, selector: "sexual" }, scan([ALL]));
  await done;
  const rows = t.getWrittenResources()[0].data.rows as Array<{ appid: number; sexualTags: string[] }>;
  assertEquals(rows.map((r) => r.appid), [9104, 9105]);
  assertEquals(rows.map((r) => r.sexualTags), [["Sexual Content"], ["Hentai"]]);
});

Deno.test("an incomplete scan is refused unless allowPartial; partial output is flagged", async () => {
  const data = scan([KEEP, DROP], false, 1);
  await assertRejects(() => run({}, data).done, Error, "incomplete");
  const { t, done } = run({ allowPartial: true }, data);
  await done;
  const w = t.getWrittenResources()[0].data;
  // Only pages the marker covers are read.
  assertEquals([w.count, w.sourceComplete], [KEEP.length, false]);
  assertEquals(t.getLogsByLevel("warning").length, 1);
});

Deno.test("a missing taglist or catalog is an error before anything is written", async () => {
  const t = testContext({ globalArgs: G, modelData: { cat: scan([ALL]) } });
  // deno-lint-ignore no-explicit-any
  await assertRejects(() => behavior.methods.select.execute(defaults as any, t.ctx), Error, "no stored tag list");
  const t2 = testContext({ globalArgs: { catalog: "nope" }, modelData: {} });
  // deno-lint-ignore no-explicit-any
  await assertRejects(() => behavior.methods.select.execute(defaults as any, t2.ctx), Error, "no stored data");
  assertEquals([t.getWrittenResources().length, t2.getWrittenFiles().length], [0, 0]);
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
