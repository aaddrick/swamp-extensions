/**
 * Structure of the opt-in live-smoke workflow (it is only run by hand, against
 * the live API; this offline test keeps it honest): every steam-store behavior
 * method runs exactly once, nothing may fail silently, and the run ends in an
 * assert gate that reads every behavior's output.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parse } from "@std/yaml";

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

const wf = parse(Deno.readTextFileSync(new URL("./workflow-live-smoke.yaml", import.meta.url))) as { jobs: Job[] };
const steps = wf.jobs.flatMap((j) => j.steps);

Deno.test("live-smoke: every behavior method runs exactly once", () => {
  const calls = steps.filter((s) => s.task.type === "behavior").map((s) =>
    `${String(s.task.behaviorType).replace("@aaddrick/steam-store/", "")}.${s.task.methodName}`
  );
  assertEquals(calls.sort(), [
    "catalog.query",
    "catalog.scan",
    "categories.sync",
    "details.get",
    "items.get",
    "media.download",
    "players.get",
    "select.select",
    "taglist.sync",
  ]);
});

Deno.test("live-smoke: no step may fail silently; verify waits for fetch", () => {
  for (const s of steps) assertEquals(s.allowFailure ?? false, false, `${s.name} allows failure`);
  const verify = wf.jobs.find((j) => j.name === "verify")!;
  assertEquals(verify.dependsOn, [{ job: "fetch", condition: { type: "succeeded" } }]);
});

Deno.test("live-smoke: the gate is an assert after select that reads every behavior's output", () => {
  const verify = wf.jobs.find((j) => j.name === "verify")!;
  const gate = verify.steps.at(-1)!;
  assertEquals([gate.name, gate.task.type], ["gate", "assert"]);
  assertEquals(gate.dependsOn, [{ step: "select", condition: { type: "succeeded" } }]);
  const expr = String(gate.task.expr);
  const names = steps.filter((s) => s.task.type === "behavior").map((s) => String(s.task.behaviorName));
  assert(names.length === 9);
  for (const n of new Set(names)) assertStringIncludes(expr, `data.latest("${n}"`);
  // The select reads the scan, so the scan's completeness flows into the gate.
  const select = steps.find((s) => s.name === "select")!;
  assertEquals((select.task.globalArgs as Record<string, string>).catalog, "smoke-scan");
  assertStringIncludes(expr, "sourceComplete");
});
