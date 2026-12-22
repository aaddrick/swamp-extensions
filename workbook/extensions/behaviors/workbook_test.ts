import { assertEquals, assertRejects, assertStringIncludes, assertThrows } from "jsr:@std/assert@1";
import { page } from "../reports/workbook.ts";
import type * as Page from "../../page/src/data.ts";
import { behavior, withGuide, type Box, type C, type Task, type View } from "./workbook.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** Compiles only while the page (page/) has the same fields as the records. */
type Same<A, B> = [keyof A] extends [keyof B] ? [keyof B] extends [keyof A] ? B extends A ? true : never : never : never;
const _same: [Same<Page.Task, Task>, Same<Page.Box, Box>, Same<Page.View, View>] = [true, true, true];

/** Records in memory, each checked against its schema as it is written. */
function context(repoDir = "") {
  const own: Any = {};
  const ctx: C = {
    definition: { name: "workbook" }, modelType: "type", modelId: "id",
    readModelData: (_b, spec) => Promise.resolve(Object.values(own[spec] ?? {}).map((v) => ({ attributes: structuredClone(v) as Any }))),
    readResource: (name) => Promise.resolve(Object.values(own as Record<string, Any>).map((s) => s[name]).find(Boolean) ?? null),
    writeResource: (spec, name, value) => {
      (behavior.resources as Any)[spec].schema.strict().parse(value);
      (own[spec] ??= {})[name] = structuredClone(value);
      return Promise.resolve({ name });
    },
    repoDir,
    extensionFile: (path) => new URL(`../../${path}`, import.meta.url).pathname,
    logger: { info: () => {} },
    dataRepository: { delete: (_t, _i, name) => { for (const s of Object.values(own) as Any[]) delete s[name]; return Promise.resolve(); } },
  };
  const run = (method: string, args: Any = {}) =>
    Promise.resolve().then(() => (behavior.methods as Any)[method].execute((behavior.methods as Any)[method].arguments.parse(args), ctx));
  return { own, run };
}

async function plan() {
  const { own, run } = context();
  await run("section", { id: "next", title: "Next to build" });
  await run("section", { id: "owner", title: "Waiting on the owner" });
  await run("section", { id: "later", title: "Later" });
  await run("addMany", { tasks: [
    { id: 18, title: "Upload" }, { id: 31, title: "Verify", after: [18] }, { title: "Schedule", after: [18, 31] },
    { title: "Channel", section: "owner" },
  ] });
  return { run, own, list: () => own.open.open.tasks.map((x: Any) => x.id), open: (n: number) => own.open.open.tasks.find((x: Any) => x.id === n) };
}

Deno.test(`new tasks get the next free number and are listed in order with what blocks them`, async () => {
  const p = await plan();
  assertEquals(p.list(), [18, 31, 32, 33]);
  assertEquals(p.open(32).blockedBy, [18, 31]);
  assertEquals("body" in p.open(18), false);
  assertEquals(p.own.open.open.list, "next:\n18. Upload\n31. Verify (after 18)\n32. Schedule (after 18, 31)\n\nowner:\n33. Channel");
});

Deno.test(`a finished task leaves the list, frees what waited, keeps its number and can come back`, async () => {
  const p = await plan();
  await p.run("done", { id: 18 });
  assertEquals(p.list(), [31, 32, 33]);
  assertEquals(p.open(31).blockedBy, []);
  assertEquals(p.own.task["task-18"].title, "Upload");
  await p.run("done", { id: 33 });
  await p.run("add", { title: "New" });
  assertEquals(p.list(), [31, 32, 34]);
  await p.run("reopen", { id: 18 });
  assertEquals(p.list(), [18, 31, 32, 34]);
});

Deno.test(`move puts a task before another, or at the end of a section`, async () => {
  const p = await plan();
  await p.run("move", { id: 32, before: 31 });
  assertEquals(p.list(), [18, 32, 31, 33]);
  await p.run("move", { id: 31, before: 18 });
  assertEquals(p.list(), [31, 18, 32, 33]);
  await p.run("move", { id: 33, before: 32 });
  assertEquals(p.open(33).section, "next");
  await p.run("move", { id: 31, section: "later" });
  assertEquals(p.list(), [18, 33, 32, 31]);
  await assertRejects(() => p.run("move", { id: 31 }), Error, "before or section");
});

Deno.test(`edit changes only what is given, and refuses an unclear replacement or a loop`, async () => {
  const p = await plan();
  await p.run("edit", { id: 18, body: "one two two" });
  await p.run("edit", { id: 18, oldText: "one", newText: "$& 1" });
  assertEquals(p.own.task["task-18"].body, "$& 1 two two");
  assertEquals(p.own.task["task-18"].title, "Upload");
  await assertRejects(() => p.run("edit", { id: 18, oldText: "two", newText: "x" }), Error, "2 times");
  await assertRejects(() => p.run("edit", { id: 18, after: [32] }), Error, "wait for itself");
  await assertRejects(() => p.run("edit", { id: 18, after: [99] }), Error, "no task 99");
  assertEquals(p.own.task["task-18"].after, []);
  const ring = [{ id: 40, title: "a", after: [41] }, { id: 41, title: "b", after: [42] }, { id: 42, title: "c", after: [41] }];
  await assertRejects(() => p.run("addMany", { tasks: ring }), Error, "wait for itself");
});

Deno.test(`the handover is overwritten or changed in place, and the page shows it all`, async () => {
  const p = await plan();
  await p.run("handover", { text: "# Handover\n\n## Now\n\nold" });
  await p.run("handover", { oldText: "old", newText: "new" });
  const md = page(p.own.open.open, { 31: "how" }, p.own.handover.handover.text);
  assertStringIncludes(md, "## Next to build\n\n**18. Upload**\n\n**31. Verify** *(after 18)*\n\nhow");
  assertStringIncludes(md, "## Waiting on the owner\n\n**33. Channel**");
  assertStringIncludes(md, "# Handover\n\n## Now\n\nnew");
});

Deno.test(`nothing is overwritten that changed since it was read`, async () => {
  const p = await plan();
  const seen = p.own.task["task-18"].changedAt;
  await new Promise((r) => setTimeout(r, 2));
  await p.run("edit", { id: 18, body: "a session", seen });
  await assertRejects(() => p.run("edit", { id: 18, body: "the page", seen }), Error, "changed since");
  assertEquals(p.own.task["task-18"].body, "a session");
});

Deno.test(`a box is added, changed in part, put under another and removed with its arrows`, async () => {
  const p = await plan();
  await p.run("boxMany", { boxes: [{ id: "a", title: "A", to: [{ id: "b", label: "then" }] }, { id: "b", title: "B" }] });
  await p.run("box", { id: "c", title: "C", below: "a" });
  const row = (x: string) => p.own.box[`box-${x}`].row;
  assertEquals([row("a"), row("c"), row("b")], [0, 1, 2]);
  await p.run("box", { id: "b", built: true });
  assertEquals([p.own.box["box-b"].title, p.own.box["box-b"].built], ["B", true]);
  await assertRejects(() => p.run("box", { id: "b", row: 1 }), Error, "would both be at");
  await assertRejects(() => p.run("box", { id: "b", to: [{ id: "x" }] }), Error, "isn't there");
  await p.run("removeBox", { id: "b" });
  assertEquals(p.own.box["box-a"].to, []);
  assertEquals("box-b" in p.own.box, false);
});

Deno.test(`a tab is added, renamed, moved and removed`, async () => {
  const p = await plan();
  await p.run("view", { id: "tasks", title: "Tasks", layout: "list" });
  await p.run("view", { id: "docs", title: "Docs", layout: "files", folder: "docs/intents", before: "tasks" });
  assertEquals(p.own.view["view-docs"].order < p.own.view["view-tasks"].order, true);
  await p.run("view", { id: "docs", title: "Intents" });
  assertEquals(p.own.view["view-docs"].folder, "docs/intents");
  await assertRejects(() => p.run("view", { id: "new" }), Error, "needs a title and a layout");
  await p.run("removeView", { id: "docs" });
  assertEquals(Object.keys(p.own.view), ["view-tasks"]);
});

Deno.test("setup starts an empty workbook only, with a tab for each folder", async () => {
  const { own, run } = context();
  await assertRejects(() => run("add", { title: "T" }), Error, "run setup first");
  await assertRejects(() => run("setup", { folders: ["docs/tasks"] }), Error, "two tabs");
  await run("setup", { folders: ["docs/open_questions", "docs/notes/"], file: "CLAUDE.md" });
  assertEquals(Object.values(own.view).map((v: Any) => `${v.id}|${v.title}`), ["tasks|Tasks", "flowchart|Flowchart", "handover|Handover", "open-questions|Open questions", "notes|Notes", "claude|CLAUDE"]);
  await run("add", { title: "T" });
  assertEquals(own.open.open.list, "next:\n1. T");
  await assertRejects(() => run("setup"), Error, "isn't empty");
});

Deno.test("a section is added in its place, and removed only without tasks", async () => {
  const p = await plan();
  await p.run("section", { id: "small", title: "Small", before: "owner" });
  assertEquals(p.own.open.open.sections.map((s: Any) => s.id), ["next", "small", "owner", "later"]);
  await p.run("removeSection", { id: "small" });
  assertEquals(p.own.open.open.sections.length, 3);
  await assertRejects(() => p.run("removeSection", { id: "next" }), Error, "still has tasks 18, 31, 32");
  await assertRejects(() => p.run("move", { id: 18, section: "nowhere" }), Error, "there is no section nowhere; there are: next, owner, later");
});

Deno.test("restore brings back every record as it was", async () => {
  const p = await plan(), q = context();
  await p.run("done", { id: 18 });
  await p.run("handover", { text: "now" });
  await p.run("box", { id: "a", title: "A" });
  await p.run("view", { id: "t", title: "T", layout: "list" });
  const of = (s: string) => Object.values(p.own[s]);
  await q.run("restore", { sections: of("section"), tasks: of("task"), boxes: of("box"), views: of("view"), handover: p.own.handover.handover });
  assertEquals(q.own, p.own);
});

Deno.test("the CLAUDE.md block is added once, replaced after that, and leaves the rest alone", () => {
  const block = (x: string) => `<!-- BEGIN workbook: ${x} -->\n${x}\n<!-- END workbook -->`;
  const one = withGuide("# Mine\n", block("a"));
  assertEquals(one, `# Mine\n\n${block("a")}\n`);
  assertEquals(withGuide(one + "\n## After\n", block("b")), `# Mine\n\n${block("b")}\n\n## After\n`);
  assertEquals(withGuide("", block("a")), `${block("a")}\n`);
  assertThrows(() => withGuide("<!-- END workbook -->", block("a")), Error, "lost its first or last line");
});

Deno.test({
  name: "install writes the page and the block, and keeps what was chosen",
  ignore: (await Deno.permissions.query({ name: "write" })).state !== "granted",
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "Acme shop " });
    try {
      const { own, run } = context(dir);
      await Deno.writeTextFile(`${dir}/AGENTS.md`, "# Rules\n");
      await assertRejects(() => run("install"), Error, "give a title the first time");
      await run("install", { title: "Acme: \"tasks\"", name: "acme", files: ["docs/**/*.md"], server: "ws://127.0.0.1:9090" });
      await run("install");
      const yaml = await Deno.readTextFile(`${dir}/extensions/apps/acme-workbook/app.yaml`);
      assertStringIncludes(yaml, 'title: "Acme: \\"tasks\\""');
      assertStringIncludes(yaml, 'files: ["docs/**/*.md"]');
      const doc = await Deno.readTextFile(`${dir}/AGENTS.md`);
      assertEquals(doc.split("BEGIN workbook").length, 2);
      assertStringIncludes(doc, "--server ws://127.0.0.1:9090");
      assertStringIncludes(doc, "http://127.0.0.1:9090/apps/@aaddrick/acme-workbook");
      assertEquals(own.installed.installed.name, "acme");
      assertEquals((await Deno.stat(`${dir}/extensions/apps/acme-workbook/dist/assets/page.js`)).isFile, true);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
