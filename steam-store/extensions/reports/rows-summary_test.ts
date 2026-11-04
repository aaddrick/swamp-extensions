import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { MAX_DISTINCT, report, summarize, toMarkdown } from "./rows-summary.ts";

Deno.test("summarize: histograms categorical fields, skips lists and high-cardinality fields", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    appid: i,
    mac: i % 3 === 0,
    deckCompatLabel: ["Verified", "Playable", ""][i % 3],
    discountPct: i < 5 ? 20 : null,
    tagNames: ["x"],
  }));
  const h = summarize(rows);
  assertEquals(Object.keys(h).sort(), ["deckCompatLabel", "discountPct", "mac"]);
  assertEquals(h.mac, [{ value: "false", count: 20 }, { value: "true", count: 10 }]);
  assertEquals(h.discountPct, [{ value: "(none)", count: 25 }, { value: "20", count: 5 }]);
});

Deno.test("report reads the rows resource from the run's handles", async () => {
  const rows = [{ appid: 1, linux: true }, { appid: 2, linux: false }];
  const content = new TextEncoder().encode(JSON.stringify({ count: 2, rows }));
  const result = await report.execute({
    modelType: "@aaddrick/steam-store/select",
    modelId: "m1",
    definition: { name: "steamstats-select" },
    dataHandles: [{ name: "sel", specName: "rows", version: 1 }],
    dataRepository: {
      getContent: (_t, id, name, v) => Promise.resolve(id === "m1" && name === "sel" && v === 1 ? content : null),
    },
  });
  assertEquals(result.json.count, 2);
  assertEquals(result.json.histograms, {
    appid: [{ value: "1", count: 1 }, { value: "2", count: 1 }],
    linux: [{ value: "false", count: 1 }, { value: "true", count: 1 }],
  });
  assertStringIncludes(result.markdown, "**Rows:** 2");
  assertStringIncludes(result.markdown, "## linux\n\n| value | count |\n|---|---:|\n| false | 1 |\n| true | 1 |\n");
});

Deno.test("report without a rows handle says so instead of reporting zero", async () => {
  const result = await report.execute({
    modelType: "t",
    modelId: "m",
    definition: { name: "d" },
    dataHandles: [],
    dataRepository: { getContent: () => Promise.resolve(null) },
  });
  assertEquals(result.json.count, null);
});

Deno.test("summarize: exactly MAX_DISTINCT (12) distinct values is categorical, 13 is not", () => {
  assertEquals(MAX_DISTINCT, 12);
  const twelve = Array.from({ length: 12 }, (_, i) => ({ v: `v${String(i).padStart(2, "0")}` }));
  assertEquals(summarize(twelve).v?.length, 12);
  const thirteen = [...twelve, { v: "v12" }];
  assertEquals(Object.keys(summarize(thirteen)), []);
});

Deno.test("summarize: equal counts tie-break by value ascending, independent of row order", () => {
  const rows = [{ k: "b" }, { k: "c" }, { k: "a" }, { k: "c" }];
  assertEquals(summarize(rows).k, [
    { value: "c", count: 2 },
    { value: "a", count: 1 },
    { value: "b", count: 1 },
  ]);
});

Deno.test("toMarkdown escapes | in values so the table keeps two columns", () => {
  const md = toMarkdown("T", 1, { name: [{ value: "a|b", count: 1 }] });
  assertEquals(md, "# T\n\n**Rows:** 1\n\n## name\n\n| value | count |\n|---|---:|\n| a\\|b | 1 |\n");
});

function ctxWith(content: Uint8Array | null) {
  return {
    modelType: "@aaddrick/steam-store/select",
    modelId: "m1",
    definition: { name: "steamstats-select" },
    dataHandles: [{ name: "sel", specName: "rows", version: 1 }],
    dataRepository: { getContent: () => Promise.resolve(content) },
  };
}

Deno.test("report: a rows handle with no content, or content without a rows array, is an error", async () => {
  await assertRejects(() => report.execute(ctxWith(null)), Error, "rows resource sel has no content");
  const noRows = new TextEncoder().encode(JSON.stringify({ count: 2 }));
  await assertRejects(() => report.execute(ctxWith(noRows)), Error, "rows resource sel has no rows array");
});
