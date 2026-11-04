import { assertEquals, assertStringIncludes } from "@std/assert";
import { report, summarize } from "./rows-summary.ts";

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
  assertStringIncludes(result.markdown, "**Rows:** 2");
  assertStringIncludes(result.markdown, "## linux");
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
