/**
 * The find-op-games use case, tested from its YAML: structure (the
 * `ci-release-job.bats` analogue) and the criteria themselves, by running the
 * real `select` behavior with the step's own arguments over near-miss items.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parse } from "@std/yaml";
import { clone, type Rec, testContext } from "../fixtures/helpers.ts";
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

const byAppid = (appid: number) => [...KEEP, ...DROP].find((i) => i.appid === appid)!;

/**
 * Catalog order fed to select: keepers deliberately out of sort order, with the
 * 9002/9003 tie fed as 9003 first, so a missing or unstable sort shows.
 */
const FEED = [9004, 9101, 9102, 9103, 9003, 9104, 9105, 9106, 9001, 9107, 9108, 9002].map(byAppid);

async function runSelect(maxReviews: number) {
  const items = FEED;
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
  // 9001 (97 %, 1999), then the (97 %, 1000) tie 9002/9003 in feed order (9003 was fed
  // first: the sort is stable), then 9004 (95 %, 500). The feed order is 9004, 9003, 9001, 9002.
  const rows = t.getWrittenResources()[0].data.rows as Array<{ appid: number }>;
  assertEquals(rows.map((r) => r.appid), [9001, 9003, 9002, 9004]);
  const csvIds = csv.split("\r\n").slice(1, -1).map((line) => line.split(",")[0]);
  assertEquals(csvIds, ["9001", "9003", "9002", "9004"]);
  assertStringIncludes(csv, ",True,");
});

Deno.test("content descriptor 3 or 4 dropped, descriptor 1 (with 2) kept", async () => {
  const ids = ((await runSelect(2000)).getWrittenResources()[0].data.rows as Array<{ appid: number }>).map((r) =>
    r.appid
  );
  assert(ids.includes(9003), "descriptors [1, 2] must be kept");
  assert(!ids.includes(9106), "descriptor 3 must be dropped");
  assert(!ids.includes(9107), "descriptor 4 (with 2) must be dropped");
});

interface GateEnv {
  clone(): GateEnv;
  registerFunction(signature: string, fn: (...args: unknown[]) => unknown): GateEnv;
  parse(expr: string): (vars: Record<string, unknown>) => unknown;
}

/**
 * Evaluate the gate's `expr`, exactly as written in the YAML, in swamp's CEL
 * environment. `data.latest(behavior, name)` is registered as a member
 * function on the `data` map that records its arguments and returns
 * `{attributes}`; `inputs.maxReviews` is bound as a variable.
 */
function evalGate(attributes: Record<string, unknown>, maxReviews: number) {
  const expr = step("select", "gate").task.expr as string;
  const base = testContext({ globalArgs: {} }).ctx.createCelEnvironment() as unknown as GateEnv;
  const calls: unknown[][] = [];
  const env = base.clone().registerFunction("map.latest(string, string): dyn", (_data, behaviorName, dataName) => {
    calls.push([behaviorName, dataName]);
    return { attributes: clone(attributes) };
  });
  const result = env.parse(expr)({ data: {}, inputs: { maxReviews } });
  return { result, calls };
}

Deno.test("gate re-checks every row: true on the real select output, false for any offending row", async () => {
  const max = wf.inputs.properties.maxReviews.default;
  const [resource] = (await runSelect(max)).getWrittenResources();
  const written = resource.data as Record<string, unknown> & {
    count: number;
    rows: Array<Record<string, unknown>>;
  };
  assertEquals(written.count, KEEP.length);
  // select really writes the instance the gate reads: the rows resource under the step's `name`.
  const selInputs = (step("select", "select").task as unknown as { inputs: { name: string } }).inputs;
  assertEquals([resource.specName, resource.name], ["rows", selInputs.name]);

  const ok = evalGate(written, max);
  assertEquals(ok.result, true);
  // The gate reads the select step's own output: its behavior and instance name.
  const sel = step("select", "select").task as unknown as { behaviorName: string; inputs: { name: string } };
  assert(ok.calls.length > 0);
  for (const c of ok.calls) assertEquals(c, [sel.behaviorName, sel.inputs.name]);

  // One offending row among otherwise valid ones, per criterion. Row 1 is replaced each time.
  const offenders: Array<[string, Record<string, unknown>]> = [
    ["score 8", { reviewScore: 8 }],
    ["reviewCount == maxReviews", { reviewCount: max }],
    ["sexual tag group", { sexual: true }],
    ["content descriptor 3", { contentDescriptorids: [3] }],
    ["content descriptor 4", { contentDescriptorids: [2, 4] }],
  ];
  for (const [why, over] of offenders) {
    const rows = written.rows.map((r, i) => (i === 1 ? { ...r, ...over } : r));
    assertEquals(evalGate({ ...written, rows }, max).result, false, why);
  }
  // Empty output, and a count that disagrees with the rows, also fail.
  assertEquals(evalGate({ ...written, count: 0, rows: [] }, max).result, false, "empty");
  assertEquals(evalGate({ ...written, count: written.count + 1 }, max).result, false, "count above rows");
  assertEquals(evalGate({ ...written, count: written.count - 1 }, max).result, false, "count below rows");
  // The bound comes from inputs.maxReviews, not a constant: 1999 reviews fails a 1999 bound.
  assertEquals(evalGate(written, 1999).result, false, "maxReviews 1999");
});
