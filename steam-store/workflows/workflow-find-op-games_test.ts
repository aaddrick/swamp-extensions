/**
 * The find-op-games use case, tested from its YAML: structure (the
 * `ci-release-job.bats` analogue) and the criteria themselves, by running the
 * real `select` behavior with the step's own arguments over near-miss items.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parse } from "@std/yaml";
import { type Rec, testContext } from "../fixtures/helpers.ts";
import { DROP, KEEP, KEEP_IDS } from "../fixtures/near-miss.ts";
import { behavior as select } from "../extensions/behaviors/steam-store/select.ts";

interface Step {
  name: string;
  task: Record<string, unknown> & { type: string };
  dependsOn?: Array<{ step: string; condition: { type: string } }>;
  allowFailure?: boolean;
}
interface Job {
  name: string;
  steps: Step[];
  dependsOn?: Array<{ job: string; condition: { type: string } }>;
}
interface Workflow {
  inputs: { properties: { maxReviews: { default: number } } };
  jobs: Job[];
}

const wf = parse(Deno.readTextFileSync(new URL("./workflow-find-op-games.yaml", import.meta.url))) as Workflow;
const job = (name: string) => wf.jobs.find((j) => j.name === name)!;
const step = (j: string, s: string) => job(j).steps.find((x) => x.name === s)!;

Deno.test("structure: taglist and scan run before select; the gate is an assert after select", () => {
  const fetch = job("fetch");
  assertEquals(fetch.steps.map((s) => s.task.behaviorType).sort(), [
    "@aaddrick/steam-store/catalog",
    "@aaddrick/steam-store/taglist",
  ]);
  assertEquals(job("select").dependsOn, [{ job: "fetch", condition: { type: "succeeded" } }]);
  const sel = step("select", "select");
  assertEquals([sel.task.behaviorType, sel.task.methodName], ["@aaddrick/steam-store/select", "select"]);
});

Deno.test("gate present and last: an assert that depends on select succeeding and cannot fail open", () => {
  const steps = job("select").steps;
  const gate = steps.at(-1)!;
  assertEquals(gate.task.type, "assert");
  assertEquals(gate.dependsOn, [{ step: "select", condition: { type: "succeeded" } }]);
  assertEquals(gate.allowFailure, false);
  assertEquals(gate.task.severity, "high");
  const expr = gate.task.expr as string;
  assertStringIncludes(expr, "count > 0");
  assertStringIncludes(expr, "r.reviewScore == 9");
  // No step in the use case may swallow its own failure.
  for (const j of wf.jobs) for (const s of j.steps) assertEquals(s.allowFailure ?? false, false, s.name);
});

Deno.test("select reads the behaviors the fetch steps write", () => {
  const g = step("select", "select").task.globalArgs as Record<string, string>;
  assertEquals(g.catalog, step("fetch", "scan").task.behaviorName);
  assertEquals(g.taglist, step("fetch", "taglist").task.behaviorName);
  const inputs = step("fetch", "scan").task.inputs as Record<string, unknown>;
  assertEquals([inputs.sort, inputs.releasedOnly, inputs.typeFilters], [2, true, { include_games: true }]);
});

/** The select step's arguments with `${{ inputs.maxReviews }}` resolved. */
function selectArgs(maxReviews: number): Record<string, unknown> {
  const raw = JSON.stringify(step("select", "select").task.inputs);
  return JSON.parse(raw.replace(/\$\{\{\s*inputs\.maxReviews\s*\}\}/g, String(maxReviews)));
}

async function runSelect(maxReviews: number) {
  const items = [...DROP, ...KEEP];
  const data: Rec[] = [
    {
      name: "scan-meta",
      specName: "scanMeta",
      attributes: {
        paramsHash: "h",
        params: {},
        startedAt: "2026-11-03T00:00:00.000Z",
        updatedAt: "2026-11-03T00:00:00.000Z",
        totalMatchingRecords: items.length,
        pages: 1,
        highWater: 1,
        uniqueItems: items.length,
        complete: true,
      },
    },
    {
      name: "page-0000",
      specName: "page",
      attributes: {
        page: 0,
        start: 0,
        metadata: { total_matching_records: items.length },
        store_items: items,
        dropped: {},
      },
    },
  ];
  const taglist: Rec[] = [{
    name: "taglist",
    specName: "taglist",
    attributes: {
      versionHash: "1",
      language: "english",
      fetchedAt: "2026-11-03T00:00:00.000Z",
      count: 3,
      byId: { "12095": "Sexual Content", "9130": "Hentai", "6650": "Nudity" },
    },
  }];
  const t = testContext({
    globalArgs: step("select", "select").task.globalArgs as { catalog: string; taglist: string },
    modelData: { "steamstats-catalog": data, "steamstats-taglist": taglist },
  });
  const args = select.methods.select.arguments.parse(selectArgs(maxReviews));
  await select.methods.select.execute(args, t.ctx);
  return t;
}

Deno.test("criteria live in the workflow: its selector keeps exactly the near-miss keepers", async () => {
  const t = await runSelect(wf.inputs.properties.maxReviews.default);
  const rows = t.getWrittenResources()[0].data.rows as Array<{ appid: number }>;
  assertEquals(rows.map((r) => r.appid).sort(), [...KEEP_IDS].sort());
});

Deno.test("reviewCount 2000 dropped, 1999 kept: maxReviews is exclusive", async () => {
  assertEquals(wf.inputs.properties.maxReviews.default, 2000);
  const ids = ((await runSelect(2000)).getWrittenResources()[0].data.rows as Array<{ appid: number }>).map((r) =>
    r.appid
  );
  assert(ids.includes(9001), "1999 reviews must be kept");
  assert(!ids.includes(9101), "2000 reviews must be dropped");
});

Deno.test("95% @ 400 reviews is dropped (score 8), so selection is score-based", async () => {
  const ids = ((await runSelect(2000)).getWrittenResources()[0].data.rows as Array<{ appid: number }>).map((r) =>
    r.appid
  );
  assert(!ids.includes(9103));
  assertStringIncludes(selectArgs(2000).selector as string, "reviewScore == 9");
});

Deno.test("Nudity-only row kept, Sexual Content dropped", async () => {
  const ids = ((await runSelect(2000)).getWrittenResources()[0].data.rows as Array<{ appid: number }>).map((r) =>
    r.appid
  );
  assert(ids.includes(9002), "Nudity (6650) alone must be kept");
  assert(!ids.includes(9104) && !ids.includes(9105), "Sexual Content / Hentai must be dropped");
});

Deno.test("CSV header matches the steamstats column layout, sorted pct desc then count desc", async () => {
  const t = await runSelect(2000);
  const csv = t.getWrittenFiles()[0].text!;
  assertEquals(
    csv.split("\r\n")[0],
    "appid,name,review_count,percent_positive,price,original_price,discount_pct,release_date,developers," +
      "publishers,steam_deck,windows,mac,linux,non_game_tags,tags,short_description,url",
  );
  const rows = t.getWrittenResources()[0].data.rows as Array<{ percentPositive: number; reviewCount: number }>;
  for (let i = 1; i < rows.length; i++) {
    const [a, b] = [rows[i - 1], rows[i]];
    assert(
      a.percentPositive > b.percentPositive ||
        (a.percentPositive === b.percentPositive && a.reviewCount >= b.reviewCount),
    );
  }
  assertStringIncludes(csv, ",True,");
});
