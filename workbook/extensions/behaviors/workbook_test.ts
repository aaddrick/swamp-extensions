import { assertEquals, assertRejects, assertStringIncludes, assertThrows } from "jsr:@std/assert@1";
import { page } from "../reports/workbook.ts";
import type * as Page from "../../page/src/data.ts";
import { behavior, folderPath, withGuide, type Box, type C, type Task, type View } from "./workbook.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** Compiles only while the page (page/) has the same fields as the records. */
type Same<A, B> = [keyof A] extends [keyof B] ? [keyof B] extends [keyof A] ? B extends A ? true : never : never : never;
const _same: [Same<Page.Task, Task>, Same<Page.Box, Box>, Same<Page.View, View>] = [true, true, true];

/** Records in memory, each checked against its schema as it is written. */
function context(repoDir = "", name = "workbook") {
  const own: Any = {};
  const ctx: C = {
    definition: { name }, modelType: "type", modelId: "id",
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

async function plan(repoDir = "") {
  const { own, run } = context(repoDir);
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
  const block = (x: string) => `<!-- BEGIN workbook: written by ${x} -->\n${x}\n<!-- END workbook -->`;
  const one = withGuide("# Mine\n", block("a"));
  assertEquals(one, `# Mine\n\n${block("a")}\n`);
  assertEquals(withGuide(one + "\n## After\n", block("b")), `# Mine\n\n${block("b")}\n\n## After\n`);
  assertEquals(withGuide("", block("a")), `${block("a")}\n`);
  // A text about the block isn't the block, and Windows line ends stay.
  const prose = "What is between `<!-- BEGIN workbook` and `<!-- END workbook -->` is generated.\n<!-- BEGIN workbook-rules -->\n";
  assertEquals(withGuide(prose, block("a")), `${prose}\n${block("a")}\n`);
  const windows = withGuide("# Mine\r\n", block("a"));
  assertEquals(windows.replaceAll("\r\n", "").includes("\n"), false);
  assertEquals(withGuide(windows + "after\r\n", block("b")), windows.replace("by a", "by b").replace("\r\na\r\n", "\r\nb\r\n") + "after\r\n");
  assertThrows(() => withGuide(`${one}\n${block("b")}`, block("c")), Error, "once each");
  assertThrows(() => withGuide("<!-- END workbook -->", block("a")), Error, "once each");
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
      assertStringIncludes(doc, "http://127.0.0.1:9090/apps/@local/acme-workbook");
      assertEquals(own.installed.installed.name, "acme");
      await run("install", { server: "", collective: "acme" });
      assertStringIncludes(await Deno.readTextFile(`${dir}/extensions/apps/acme-workbook/app.yaml`), 'name: "@acme/acme-workbook"');
      assertEquals((await Deno.readTextFile(`${dir}/AGENTS.md`)).includes("--server"), false);
      // One workbook to a repo, and a file that isn't UTF-8 stays as it is.
      const other = context(dir, "other");
      await assertRejects(() => other.run("install", { title: "Other", name: "acme" }), Error, "belongs to workbook workbook");
      await Deno.writeFile(`${dir}/CLAUDE.md`, new Uint8Array([0x23, 0x20, 0xe9, 0x0a]));
      await assertRejects(() => run("install"), Error, "isn't UTF-8");
      assertEquals([...await Deno.readFile(`${dir}/CLAUDE.md`)], [0x23, 0x20, 0xe9, 0x0a]);
      assertEquals((await Deno.stat(`${dir}/extensions/apps/acme-workbook/dist/assets/page.js`)).isFile, true);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test("the order holds however often things are put in the same place", async () => {
  const p = await plan();
  await p.run("view", { id: "a", title: "A", layout: "list" });
  await p.run("view", { id: "b", title: "B", layout: "list" });
  await p.run("view", { id: "c", title: "C", layout: "list" });
  for (let i = 0; i < 80; i++) {
    const [id, before] = i % 2 ? [31, 32] : [32, 31];
    await p.run("move", { id, before });
    const at = p.list();
    assertEquals([at[0], at.indexOf(before) - at.indexOf(id)], [18, 1]);
    const [v, w] = i % 2 ? ["b", "c"] : ["c", "b"];
    await p.run("view", { id: v, before: w });
    const tabs = (Object.values(p.own.view) as View[]).sort((x, y) => x.order - y.order).map((x) => x.id);
    assertEquals(tabs, ["a", v, w]);
  }
});

Deno.test("moving a tab doesn't outdate it, changing it does", async () => {
  const p = await plan();
  await p.run("view", { id: "a", title: "A", layout: "list" });
  await p.run("view", { id: "b", title: "B", layout: "list" });
  const seen = p.own.view["view-b"].changedAt;
  await new Promise((r) => setTimeout(r, 2));
  await p.run("view", { id: "b", before: "a" });
  await p.run("view", { id: "b", title: "Mine", seen });
  await assertRejects(() => p.run("view", { id: "b", title: "Theirs", seen }), Error, "changed since");
});

Deno.test("finishing a task twice keeps the first date", async () => {
  const p = await plan();
  await p.run("done", { id: 18 });
  const at = p.own.task["task-18"].doneAt;
  await new Promise((r) => setTimeout(r, 2));
  await p.run("done", { id: 18 });
  assertEquals(p.own.task["task-18"].doneAt, at);
});

Deno.test("restore refuses doubles before it writes anything", async () => {
  const p = await plan(), q = context();
  const task = p.own.task["task-18"];
  const all = { sections: Object.values(p.own.section), tasks: [task, task], boxes: [], views: [], handover: null };
  await assertRejects(() => q.run("restore", all), Error, "two tasks would be called 18");
  assertEquals(q.own, {});
});

Deno.test("a server's address can't carry a command", () => {
  const ok = (server: string) => behavior.methods.install.arguments.safeParse({ server }).success;
  for (const s of ["ws://127.0.0.1:9090", "wss://swamp.example.com/acme", "http://[::1]:9090"]) assertEquals(ok(s), true);
  for (const s of ["ws://x;ls", "ws://$(ls)", "ws://a:b@x", "ws://x y", "ftp://x"]) assertEquals(ok(s), false);
});

Deno.test("a text written where there was none is refused if there is one by now", async () => {
  const p = await plan();
  await p.run("handover", { text: "a session's" });
  await assertRejects(() => p.run("handover", { text: "the page's", seen: "" }), Error, "changed since");
  assertEquals(p.own.handover.handover.text, "a session's");
});

Deno.test("a task moved within its group stays in it, and moving doesn't outdate its text", async () => {
  const { own, run } = context();
  await run("setup");
  await run("addMany", { tasks: ["A", "A", "B", "B"].map((group, i) => ({ title: `${group}${i + 1}`, group })) });
  const seen = own.task["task-1"].changedAt;
  await run("move", { id: 1, before: 3 });
  assertEquals([own.open.open.tasks.map((t: Any) => t.id), own.task["task-1"].group], [[2, 1, 3, 4], "A"]);
  await run("move", { id: 1, before: 4 });
  assertEquals(own.task["task-1"].group, "B");
  await run("edit", { id: 1, body: "still fits", seen });
});

Deno.test("removeTask takes a task out everywhere", async () => {
  const p = await plan();
  await p.run("box", { id: "a", title: "A", tasks: [18, 31] });
  await p.run("removeTask", { id: 18 });
  assertEquals("task-18" in p.own.task, false);
  assertEquals([p.own.task["task-31"].after, p.own.task["task-32"].after, p.own.box["box-a"].tasks], [[], [31], [31]]);
  assertEquals(p.list(), [31, 32, 33]);
});

Deno.test("refused: files swamp would refuse, unknown sections on a tab, two boxes in one place", async () => {
  const ok = (f: string) => behavior.methods.install.arguments.safeParse({ files: [f] }).success;
  for (const f of ["docs/**/*.md", "CLAUDE.md", "a b/?.md", ".github/x.md"]) assertEquals(ok(f), true, f);
  for (const f of ["/abs/*.md", "docs/{a,b}.md", "docs/../x", "./x", "a//b", "a\\b", "!x"]) assertEquals(ok(f), false, f);
  const p = await plan();
  await assertRejects(() => p.run("view", { id: "t", title: "T", layout: "list", sections: ["nxt"] }), Error, "there is no section nxt");
  const box = (id: string) => ({ id, title: id, note: "", built: false, text: "", tasks: [], column: 0, row: 0, to: [], changedAt: "" });
  await assertRejects(() => context().run("restore", { sections: [], tasks: [], boxes: [box("a"), box("b")], views: [], handover: null }), Error, "would both be at");
});

Deno.test("setup names folders it can't make an address of", async () => {
  const { own, run } = context();
  await run("setup", { folders: ["docs/\u0434\u043e\u043a\u0438"] });
  assertEquals(own.view["view-documents-1"].folder, "docs/\u0434\u043e\u043a\u0438");
});

Deno.test("a backup's folder: full, from home, or from the repo", () => {
  const at = (f: string) => folderPath(f, "/repo", () => "/home/me");
  assertEquals(["/x/y/", "~/b", "~", "b/c", "C:\\b", "/"].map(at), ["/x/y", "/home/me/b", "/home/me", "/repo/b/c", "C:\\b", "/"]);
  assertThrows(() => at("~you/b"), Error, "another person's home");
  assertThrows(() => folderPath("~/b", "/repo", () => undefined), Error, "isn't known");
});

Deno.test({
  name: "backup writes what restore takes, only when something changed, and deletes only its own old files",
  ignore: (await Deno.permissions.query({ name: "write" })).state !== "granted",
  fn: async () => {
    const dir = await Deno.makeTempDir();
    try {
      const files = () => [...Deno.readDirSync(dir)].map((f) => f.name).sort();
      await assertRejects(() => context().run("backup", { folder: dir }), Error, "nothing to back up");
      assertEquals(files(), []);
      // Another repo's backups among them, in the same folder.
      const p = await plan("/x/Tea shop"), others = ["mine.json", "tea-shop-workbook-notes.json", "acme-workbook-20261222T100000000Z.json", "tea-shop-workbook-20261222.json"];
      for (const f of others) await Deno.writeTextFile(`${dir}/${f}`, "keep me");
      await p.run("handover", { text: "now" });
      await p.run("box", { id: "a", title: "A" });
      await p.run("view", { id: "t", title: "T", layout: "list" });
      await p.run("backup", { folder: dir, keep: 2 });
      const first = p.own.backup.backup;
      assertEquals([first.written, first.records], [true, 10]);
      await p.run("backup", { folder: dir, keep: 2 });
      assertEquals([p.own.backup.backup.written, p.own.backup.backup.file], [false, first.file]);

      const q = context();
      await q.run("restore", JSON.parse(await Deno.readTextFile(first.file)));
      for (const spec of ["section", "task", "box", "view", "handover", "open"]) assertEquals(q.own[spec], p.own[spec], spec);

      for (const title of ["one", "two"]) {
        await new Promise((r) => setTimeout(r, 2));
        await p.run("add", { title });
        await p.run("backup", { folder: dir, keep: 2 });
      }
      assertEquals(p.own.backup.backup.removed, [first.file.slice(dir.length + 1)]);
      const left = files();
      assertEquals(others.every((f) => left.includes(f)), true);
      assertEquals(left.length, others.length + 2);

      // The clock went back: what was just written sorts first, and stays.
      await Deno.writeTextFile(`${dir}/tea-shop-workbook-29991231T000000000Z.json`, "{}");
      await p.run("add", { title: "three" });
      await p.run("backup", { folder: dir, keep: 1 });
      assertEquals((await Deno.stat(p.own.backup.backup.file)).isFile, true);
      assertEquals(files().some((f) => f.endsWith(".part")), false);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
