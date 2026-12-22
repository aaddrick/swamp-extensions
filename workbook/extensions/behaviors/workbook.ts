// A project's workbook: tasks, a handover, the boxes of a flowchart, and the tabs of
// the page that shows them (page/). Nothing here knows the project:
// even the task sections are records.
// One record per task (task-<id>), section (section-<id>), box (box-<id>) and tab
// (view-<id>), one `handover`, and `open`: the open tasks in
// order, without their text, rewritten by every method under this behavior's lock,
// because swamp can't sort by a content field. The report @aaddrick/workbook shows
// tasks and handover as one page.
import { z } from "npm:zod@4";

/** The part of swamp's method context that is used here. */
type Handle = Record<string, unknown>;
export type C = {
  definition: { name: string };
  modelType: unknown;
  modelId: string;
  readModelData(behavior: string, specName: string): Promise<{ attributes: Record<string, unknown> }[]>;
  readResource(name: string): Promise<unknown>;
  writeResource(specName: string, name: string, data: Record<string, unknown>): Promise<Handle>;
  dataRepository: { delete(type: unknown, id: string, name: string): Promise<void> };
  /** The repository's root folder. */
  repoDir: string;
  /** Where a file of this package is, pulled or loaded from a source. */
  extensionFile(path: string): string;
  logger: { info(message: string, ...args: unknown[]): void };
};

const Slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase words joined by hyphens");
const Section = Slug.describe("a section of the task list; `open` lists them");
const Id = z.number().int().positive();

const SectionSchema = z.object({
  id: Slug,
  title: z.string().min(1).max(60),
  note: z.string().describe("what belongs in it"),
  order: z.number(),
});
type Section = z.infer<typeof SectionSchema>;

const TaskSchema = z.object({
  id: Id,
  title: z.string().min(1).max(160),
  body: z.string().describe("markdown"),
  section: Section,
  group: z.string().describe("a heading within the section, or empty"),
  after: z.array(Id).describe("tasks that must be finished first"),
  order: z.number(),
  changedAt: z.string(),
  doneAt: z.string().nullable(),
});
/** One task, open or finished. */
export type Task = z.infer<typeof TaskSchema>;

const HandoverSchema = z.object({ text: z.string().min(1), writtenAt: z.string() });

const BoxSchema = z.object({
  id: Slug,
  title: z.string().min(1).max(80),
  note: z.string().describe("one line on its state, such as when it was proven"),
  built: z.boolean().describe("built and proven, by the project's own rule; anything less is false"),
  text: z.string().describe("markdown"),
  tasks: z.array(Id).describe("the tasks that are about it"),
  column: z.number().int().min(0),
  row: z.number().int().min(0),
  to: z.array(z.object({
    id: Slug,
    label: z.string().default(""),
    back: z.boolean().default(false).describe("a way back, drawn dashed at the side"),
  })).describe("the boxes it leads to"),
  changedAt: z.string(),
});
/** One box of the flowchart. */
export type Box = z.infer<typeof BoxSchema>;

const ViewSchema = z.object({
  id: Slug,
  title: z.string().min(1).max(40),
  layout: z.enum(["list", "flow", "text", "files"]).describe(
    "list: tasks; flow: the boxes and arrows; text: its own text, and the handover or one file; files: the md files of a folder, with search",
  ),
  order: z.number(),
  text: z.string().describe("markdown shown at the top"),
  sections: z.array(Section).describe("list: only these sections; empty means all"),
  handover: z.boolean().describe("text: show the handover"),
  file: z.string().describe("text: show this file, e.g. CLAUDE.md"),
  folder: z.string().describe("files: this folder, e.g. docs/decisions"),
  changedAt: z.string(),
});
/** One tab of the page. */
export type View = z.infer<typeof ViewSchema>;

const OpenSchema = z.object({
  sections: z.array(z.object({ id: Slug, title: z.string(), note: z.string() })).describe("every section, in order"),
  list: z.string().describe("the same tasks as plain lines, for reading in a terminal"),
  tasks: z.array(z.object({
    id: Id,
    title: z.string(),
    section: Section,
    group: z.string(),
    blockedBy: z.array(Id).describe("unfinished tasks it comes after; empty means it can start"),
  })),
});

const New = z.object({
  title: TaskSchema.shape.title,
  body: z.string().default(""),
  section: Section.optional().describe("the first section if left out"),
  group: z.string().default(""),
  after: z.array(Id).default([]),
});
const NewMany = z.object({ tasks: z.array(New.extend({ id: Id.optional() })).min(1) });
const Swap = {
  oldText: z.string().min(1).optional().describe("replace this, which must occur exactly once"),
  newText: z.string().optional().describe("with this"),
};
const seen = z.string().optional().describe("the time of the version you read; refused if it changed since");
const Edit = z.object({
  id: Id,
  title: TaskSchema.shape.title.optional(),
  body: z.string().optional().describe("the whole new text; for a small change use oldText and newText"),
  group: z.string().optional(),
  after: z.array(Id).optional(),
  ...Swap,
  seen,
});
const Move = z.object({
  id: Id,
  before: Id.optional().describe("put it just before this task, in that task's section"),
  section: Section.optional().describe("without `before`: to the end of this section"),
});
const One = z.object({ id: Id });
const Handover = z.object({ text: z.string().min(1).optional().describe("the whole new handover"), ...Swap, seen });

const OneBox = BoxSchema.omit({ changedAt: true }).partial().required({ id: true }).extend({
  below: Slug.optional().describe("put it in the row under this box, moving every lower row down"),
  ...Swap,
  seen,
});
const ManyBoxes = z.object({ boxes: z.array(OneBox).min(1) });
const OneView = ViewSchema.omit({ changedAt: true, order: true }).partial().required({ id: true }).extend({
  before: Slug.optional().describe("put it before this tab; a new tab goes last without it"),
  ...Swap,
  seen,
});
const OneSection = SectionSchema.omit({ order: true }).partial().required({ id: true }).extend({
  before: Slug.optional().describe("put it before this section; a new one goes last without it"),
});
const Setup = z.object({
  folders: z.array(z.string()).default([]).describe(
    "a tab for the md files of each of these folders, e.g. docs/decisions",
  ),
  file: z.string().default("").describe("a tab for this file, e.g. CLAUDE.md"),
});
const Everything = z.object({
  sections: z.array(SectionSchema),
  tasks: z.array(TaskSchema),
  boxes: z.array(BoxSchema),
  views: z.array(ViewSchema),
  handover: HandoverSchema.nullable(),
});
const InstalledSchema = z.object({
  name: Slug,
  title: z.string().min(1).max(100),
  files: z.array(z.string()),
  server: z.string(),
  page: z.string().describe("the page's address, or its path without a server"),
  installedAt: z.string(),
});
const Install = z.object({
  title: InstalledSchema.shape.title.optional().describe(
    "what swamp's app menu shows, so name the project and what is in the workbook; needed the first time",
  ),
  name: Slug.optional().describe("the project's short name; its folder's name if left out"),
  files: z.array(z.string()).optional().describe("which files the page may read, e.g. docs/**/*.md; none if left out"),
  server: z.string().regex(/^(ws|http)s?:\/\/[^\s"'`]+$/).optional().describe(
    "the address of the repo's swamp serve, if it has one",
  ),
});
const PAGE = ["index.html", "assets/page.js", "assets/page.css"];
const [BEGIN, END] = ["<!-- BEGIN workbook", "<!-- END workbook -->"];

/** The page's app.yaml in a repo. A copy per repo, since swamp's menu shows only its title and name. */
const appYaml = (w: z.infer<typeof InstalledSchema>, behavior: string) =>
  `# Written by \`${behavior} install\`: run that again instead of editing this.
name: ${JSON.stringify(`@aaddrick/${w.name}-workbook`)}
title: ${JSON.stringify(w.title)}
entry: dist/index.html
bridge: 1
platform: "1.14"
capabilities: [${w.files.length ? "data:read, files:read" : "data:read"}]
files: ${JSON.stringify(w.files)}
run: []
methods:
  - behavior: ${JSON.stringify(behavior)}
    type: "@aaddrick/workbook"
    methods: [add, edit, move, done, reopen, handover, box, view]
`;

/** What a session has to know before it loads the skill. */
const guide = (w: z.infer<typeof InstalledSchema>, behavior: string) =>
  `${BEGIN}: written by \`${behavior} install\`, run that again instead of editing -->
## Workbook

This project's tasks, handover and flowchart are records of swamp behavior \`${behavior}\`, not files.

- At the start of a session, read the open tasks and the handover:
  \`swamp data query 'modelName == "${behavior}" && name == "open"' --select attributes.list\`
  \`swamp data query 'modelName == "${behavior}" && name == "handover"' --select attributes.text\`
- Change them with the commands in the \`workbook\` skill${
    w.server && `, with \`--server ${w.server}\``
  }. Keep them up to
  date without being asked: tasks and flowchart as work is finished or changed, the handover at
  the end of a session. No secrets in them.
- People read and change the same records on the page: ${w.page}
${END}`;

/** The text with the block in place of an earlier one, or at the end. */
export function withGuide(text: string, block: string): string {
  const i = text.indexOf(BEGIN), j = text.indexOf(END);
  if (i < 0 && j < 0) return `${text.trimEnd()}${text.trim() ? "\n\n" : ""}${block}\n`;
  if (i < 0 || j < i) {
    throw new Error(
      "the workbook block has lost its first or last line: remove what is left of it and run install again",
    );
  }
  return text.slice(0, i) + block + text.slice(j + END.length);
}

const BySlug = z.object({ id: Slug });

const byOrder = (a: { order: number }, b: { order: number }) => a.order - b.order;

function changed(was: string, whole: string | undefined, oldText?: string, newText?: string): string {
  if (oldText === undefined && newText === undefined) return whole ?? was;
  if (whole !== undefined) throw new Error("give the whole text, or oldText and newText, not both");
  if (oldText === undefined || newText === undefined) throw new Error("oldText and newText go together");
  const n = was.split(oldText).length - 1;
  if (n !== 1) throw new Error(`oldText occurs ${n} times, not once`);
  return was.replace(oldText, () => newText);
}

function fresh(what: string, seen: string | undefined, now: string | undefined) {
  if (seen !== undefined && seen !== now) throw new Error(`${what} was changed since you read it: read it again`);
}

const all = async <T>(ctx: C, spec: string, schema: z.ZodType<T>) =>
  (await ctx.readModelData(ctx.definition.name, spec)).map((r) => schema.parse(r.attributes));

const read = async (ctx: C) =>
  (await ctx.readModelData(ctx.definition.name, "task")).map((r) => TaskSchema.parse(r.attributes));
const readSections = async (ctx: C) => (await all(ctx, "section", SectionSchema)).sort(byOrder);
const last = (tasks: Task[], section: string) =>
  Math.max(0, ...tasks.filter((t) => t.section === section).map((t) => t.order));
function find(tasks: Task[], id: number): Task {
  const t = tasks.find((t) => t.id === id);
  if (!t) throw new Error(`there is no task ${id}`);
  return t;
}

/** The order that puts something just before another, among the others. */
function before(items: { id: string; order: number }[], id: string, next: string, what: string): number {
  const to = items.find((o) => o.id === next && o.id !== id);
  if (!to) throw new Error(`there is no other ${what} ${next}`);
  const lower = items.filter((o) => o.id !== id && o.order < to.order).map((o) => o.order);
  return ((lower.length ? Math.max(...lower) : to.order - 2) + to.order) / 2;
}

/** Checks what tasks come after, writes the changed ones, then the list. */
async function save(ctx: C, tasks: Task[], ids: number[], sections?: Section[]) {
  sections ??= await readSections(ctx);
  for (const id of ids) {
    const { section } = find(tasks, id);
    if (!sections.some((s) => s.id === section)) {
      throw new Error(
        `there is no section ${section}; there are: ${sections.map((s) => s.id).join(", ") || "none, run setup first"}`,
      );
    }
  }
  for (const id of ids) {
    const seen = new Set<number>(), todo = [...find(tasks, id).after];
    for (let a = todo.pop(); a !== undefined; a = todo.pop()) {
      if (a === id) throw new Error(`task ${id} would wait for itself`);
      if (!seen.has(a)) seen.add(a), todo.push(...find(tasks, a).after);
    }
  }
  const dataHandles = [];
  for (const id of ids) dataHandles.push(await ctx.writeResource("task", `task-${id}`, find(tasks, id)));
  const place = (t: Task) => sections.findIndex((s) => s.id === t.section);
  const open = tasks.filter((t) => !t.doneAt).sort((a, b) => place(a) - place(b) || a.order - b.order || a.id - b.id)
    .map(({ id, title, section, group, after }) => ({
      id,
      title,
      section,
      group,
      blockedBy: after.filter((a) => !find(tasks, a).doneAt),
    }));
  const list = sections.flatMap((s) => {
    const lines = open.filter((t) => t.section === s.id).map((t) =>
      `${t.id}. ${t.title}${t.blockedBy.length ? ` (after ${t.blockedBy.join(", ")})` : ""}`
    );
    return lines.length ? [`${s.id}:`, ...lines, ""] : [];
  }).join("\n").trimEnd();
  dataHandles.push(
    await ctx.writeResource("open", "open", {
      sections: sections.map(({ id, title, note }) => ({ id, title, note })),
      list,
      tasks: open,
    }),
  );
  return { dataHandles };
}

async function change(ctx: C, id: number, how: (t: Task, all: Task[]) => Partial<Task>) {
  const tasks = await read(ctx);
  const t = find(tasks, id);
  Object.assign(t, how(t, tasks), { changedAt: new Date().toISOString() });
  return save(ctx, tasks, [id]);
}

async function addAll(ctx: C, wanted: z.infer<typeof NewMany>["tasks"]) {
  const tasks = await read(ctx);
  const sections = await readSections(ctx);
  // Ids given here count too, so that a task without one never takes a later task's.
  let top = Math.max(0, ...tasks.map((t) => t.id), ...wanted.map((w) => w.id ?? 0));
  const ids: number[] = [];
  for (const w of wanted) {
    const id = w.id ?? ++top;
    if (tasks.some((t) => t.id === id)) throw new Error(`there already is a task ${id}`);
    const section = w.section ?? sections[0]?.id ?? "";
    tasks.push({
      ...w,
      id,
      section,
      order: last(tasks, section) + 1,
      changedAt: new Date().toISOString(),
      doneAt: null,
    });
    ids.push(id);
  }
  return save(ctx, tasks, ids, sections);
}

async function fill(ctx: C, w: z.infer<typeof Everything>) {
  for (
    const [spec, schema] of [["section", SectionSchema], ["task", TaskSchema], ["box", BoxSchema], [
      "view",
      ViewSchema,
    ]] as const
  ) {
    if ((await all<unknown>(ctx, spec, schema)).length) {
      throw new Error(`this workbook isn't empty: it has records of ${spec}`);
    }
  }
  if (await ctx.readResource("handover")) throw new Error("this workbook isn't empty: it has a handover");
  for (const v of w.views) {
    if (w.views.filter((o) => o.id === v.id).length > 1) throw new Error(`two tabs would be called ${v.id}`);
  }
  const ids = new Set(w.boxes.map((b) => b.id));
  for (const b of w.boxes) {
    for (const t of b.to) if (!ids.has(t.id)) throw new Error(`${b.id} leads to ${t.id}, which isn't there`);
  }
  // The tasks first: they are what can be refused.
  const { dataHandles } = await save(ctx, w.tasks, w.tasks.map((t) => t.id), [...w.sections].sort(byOrder));
  for (const s of w.sections) dataHandles.push(await ctx.writeResource("section", `section-${s.id}`, s));
  for (const b of w.boxes) dataHandles.push(await ctx.writeResource("box", `box-${b.id}`, b));
  for (const v of w.views) dataHandles.push(await ctx.writeResource("view", `view-${v.id}`, v));
  if (w.handover) dataHandles.push(await ctx.writeResource("handover", "handover", w.handover));
  return { dataHandles };
}

async function setBoxes(ctx: C, wanted: z.infer<typeof OneBox>[]) {
  const boxes = new Map((await all(ctx, "box", BoxSchema)).map((b) => [b.id, b]));
  const write = new Set<string>();
  for (const { below, oldText, newText, seen, ...w } of wanted) {
    const was = boxes.get(w.id);
    fresh(`box ${w.id}`, seen, was?.changedAt);
    if (!was && !w.title) throw new Error(`there is no box ${w.id}; a new one needs a title`);
    const b: Box = {
      note: "",
      built: false,
      tasks: [],
      column: 0,
      to: [],
      title: "",
      row: Math.max(-1, ...[...boxes.values()].map((o) => o.row)) + 1,
      ...was,
      ...w,
      text: changed(was?.text ?? "", w.text, oldText, newText),
      changedAt: new Date().toISOString(),
    };
    if (below) {
      const over = boxes.get(below);
      if (!over || below === b.id) throw new Error(`there is no other box ${below}`);
      const row = over.row + 1;
      for (const o of boxes.values()) {
        if (o.id !== b.id && o.row >= row) boxes.set(o.id, { ...o, row: o.row + 1 }), write.add(o.id);
      }
      Object.assign(b, { row, column: w.column ?? over.column });
    }
    boxes.set(b.id, b), write.add(b.id);
  }
  const places = new Map<string, string>();
  for (const b of boxes.values()) {
    const place = `column ${b.column}, row ${b.row}`, other = places.get(place);
    if (other) throw new Error(`${b.id} and ${other} would both be at ${place}`);
    places.set(place, b.id);
    for (const t of b.to) if (!boxes.has(t.id)) throw new Error(`${b.id} leads to ${t.id}, which isn't there`);
  }
  const dataHandles = [];
  for (const id of write) dataHandles.push(await ctx.writeResource("box", `box-${id}`, boxes.get(id)!));
  return { dataHandles };
}

/** The workbook behavior: every method and what it stores. */
export const behavior = {
  type: "@aaddrick/workbook",
  version: "2026.12.22.2",
  upgrades: [{
    toVersion: "2026.12.22.2",
    description: "Adds install",
    upgradeAttributes: (old: Record<string, unknown>) => old,
  }],
  globalArguments: z.object({}),
  reports: ["@aaddrick/workbook"],
  resources: {
    task: {
      description: "One task, open or finished (task-<id>)",
      schema: TaskSchema,
      lifetime: "infinite",
      garbageCollection: 50,
    },
    handover: {
      description: "What the next session needs to know now",
      schema: HandoverSchema,
      lifetime: "infinite",
      garbageCollection: 50,
    },
    section: {
      description: "One section of the task list (section-<id>)",
      schema: SectionSchema,
      lifetime: "infinite",
      garbageCollection: 50,
    },
    box: {
      description: "One box of the flowchart (box-<id>)",
      schema: BoxSchema,
      lifetime: "infinite",
      garbageCollection: 50,
    },
    view: {
      description: "One tab of the page (view-<id>)",
      schema: ViewSchema,
      lifetime: "infinite",
      garbageCollection: 50,
    },
    installed: {
      description: "How this repo's page and CLAUDE.md block were written",
      schema: InstalledSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    open: {
      description: "The open tasks in order, without their text",
      schema: OpenSchema,
      lifetime: "infinite",
      garbageCollection: 3,
    },
  },
  methods: {
    install: {
      description:
        "Write this repo's copy of the page and the Workbook part of its CLAUDE.md (or AGENTS.md); again after an update, keeping what was chosen",
      arguments: Install,
      execute: async (args: z.infer<typeof Install>, ctx: C) => {
        const was = await ctx.readResource("installed") as z.infer<typeof InstalledSchema> | null;
        const folder = ctx.repoDir.replace(/[\\/]+$/, "").replace(/^.*[\\/]/, "");
        const title = args.title ?? was?.title;
        if (!title) {
          throw new Error(
            "give a title the first time: it is all swamp's app menu shows, so name the project and what is in it",
          );
        }
        const name = Slug.parse(
          args.name ?? was?.name ?? folder.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
        );
        const server = args.server ?? was?.server ?? "";
        const w = {
          name,
          title,
          server,
          files: args.files ?? was?.files ?? [],
          installedAt: new Date().toISOString(),
          page: `${server.replace(/^ws/, "http").replace(/\/$/, "")}/apps/@aaddrick/${name}-workbook`,
        };
        const exists = (path: string) => Deno.stat(path).then(() => true, () => false);
        const at = (path: string) => `${ctx.repoDir}/${path}`;
        const doc = await exists(at("CLAUDE.md")) || !await exists(at("AGENTS.md")) ? "CLAUDE.md" : "AGENTS.md";
        // Everything that can go wrong comes before the first write.
        const text = withGuide(
          await exists(at(doc)) ? await Deno.readTextFile(at(doc)) : "",
          guide(w, ctx.definition.name),
        );
        const page = await Promise.all(PAGE.map((f) => Deno.readFile(ctx.extensionFile(`page/dist/${f}`))));
        const app = at(`extensions/apps/${name}-workbook`);
        await Deno.mkdir(`${app}/dist/assets`, { recursive: true });
        for (const [i, f] of PAGE.entries()) await Deno.writeFile(`${app}/dist/${f}`, page[i]);
        await Deno.writeTextFile(`${app}/app.yaml`, appYaml(w, ctx.definition.name));
        await Deno.writeTextFile(at(doc), text);
        ctx.logger.info(
          `Written: extensions/apps/${name}-workbook and the Workbook part of ${doc}. The owner enables the page: swamp app approve @aaddrick/${name}-workbook${
            server && ` --server ${server}`
          }`,
        );
        return { dataHandles: [await ctx.writeResource("installed", "installed", w)] };
      },
    },
    setup: {
      description:
        "Start an empty workbook: three sections, and tabs for tasks, flowchart, handover and the documents named",
      arguments: Setup,
      execute: (args: z.infer<typeof Setup>, ctx: C) => {
        const { folders, file } = Setup.parse(args);
        const changedAt = new Date().toISOString();
        const tab = (v: Partial<View> & Pick<View, "id" | "title" | "layout">) => (
          { text: "", sections: [], handover: false, file: "", folder: "", order: 0, changedAt, ...v }
        );
        const name = (path: string) => path.replace(/\/+$/, "").replace(/^.*\//, "").replace(/\.md$/, "");
        const slug = (path: string) => name(path).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const titled = (path: string) =>
          (name(path)[0] ?? "").toUpperCase() + name(path).slice(1).replace(/[-_]+/g, " ");
        const views = [
          tab({ id: "tasks", title: "Tasks", layout: "list" }),
          tab({
            id: "flowchart",
            title: "Flowchart",
            layout: "flow",
            text: "A solid box is built and proven. A dashed one isn't yet.",
          }),
          tab({ id: "handover", title: "Handover", layout: "text", handover: true }),
          ...folders.map((folder) => tab({ id: slug(folder), title: titled(folder), layout: "files", folder })),
          ...(file ? [tab({ id: slug(file), title: titled(file), layout: "text", file })] : []),
        ].map((v, i) => ({ ...v, order: i + 1 }));
        return fill(ctx, {
          sections: [
            { id: "next", title: "Next", note: "to do, in order", order: 1 },
            { id: "waiting", title: "Waiting on someone", note: "needs an answer or an action first", order: 2 },
            { id: "later", title: "Later", note: "only if needed", order: 3 },
          ],
          tasks: [],
          boxes: [],
          views,
          handover: null,
        });
      },
    },
    restore: {
      description: "Fill an empty workbook with whole records, from a backup or another workbook",
      arguments: Everything,
      execute: (args: z.infer<typeof Everything>, ctx: C) => fill(ctx, Everything.parse(args)),
    },
    section: {
      description: "Add a section to the task list, or change only what is given of one that is there",
      arguments: OneSection,
      execute: async ({ before: next, ...w }: z.infer<typeof OneSection>, ctx: C) => {
        const sections = await readSections(ctx);
        const was = sections.find((s) => s.id === w.id);
        if (!was && !w.title) throw new Error(`there is no section ${w.id}; a new one needs a title`);
        const s: Section = {
          title: "",
          note: "",
          order: Math.max(0, ...sections.map((o) => o.order)) + 1,
          ...was,
          ...w,
        };
        if (next) s.order = before(sections, s.id, next, "section");
        const handle = await ctx.writeResource("section", `section-${s.id}`, s);
        const { dataHandles } = await save(
          ctx,
          await read(ctx),
          [],
          [...sections.filter((o) => o.id !== s.id), s].sort(byOrder),
        );
        return { dataHandles: [handle, ...dataHandles] };
      },
    },
    removeSection: {
      description: "Remove a section that no task is in, finished ones included",
      arguments: BySlug,
      execute: async (args: z.infer<typeof BySlug>, ctx: C) => {
        const sections = await readSections(ctx), tasks = await read(ctx);
        if (!sections.some((s) => s.id === args.id)) throw new Error(`there is no section ${args.id}`);
        const inside = tasks.filter((t) => t.section === args.id).map((t) => t.id);
        if (inside.length) throw new Error(`section ${args.id} still has tasks ${inside.join(", ")}`);
        await ctx.dataRepository.delete(ctx.modelType, ctx.modelId, `section-${args.id}`);
        return save(ctx, tasks, [], sections.filter((s) => s.id !== args.id));
      },
    },
    add: {
      description: "Add a task at the end of a section; it gets the next free number",
      arguments: New,
      execute: (args: z.infer<typeof New>, ctx: C) => addAll(ctx, [New.parse(args)]),
    },
    addMany: {
      description: "Add several tasks at once, with numbers of their own if given",
      arguments: NewMany,
      execute: (args: z.infer<typeof NewMany>, ctx: C) => addAll(ctx, NewMany.parse(args).tasks),
    },
    edit: {
      description: "Change a task's title, text, group or what it comes after",
      arguments: Edit,
      execute: (args: z.infer<typeof Edit>, ctx: C) =>
        change(ctx, args.id, (t) => (fresh(`task ${t.id}`, args.seen, t.changedAt), {
          title: args.title ?? t.title,
          body: changed(t.body, args.body, args.oldText, args.newText),
          group: args.group ?? t.group,
          after: args.after ?? t.after,
        })),
    },
    move: {
      description: "Move a task: just before another one, or to the end of a section",
      arguments: Move,
      execute: (args: z.infer<typeof Move>, ctx: C) => {
        if ((args.before === undefined) === (args.section === undefined)) {
          throw new Error("give before or section, one of them");
        }
        if (args.before === args.id) throw new Error("a task can't go before itself");
        return change(ctx, args.id, (t, all) => {
          if (args.section) return { section: args.section, order: last(all, args.section) + 1 };
          const next = find(all, args.before!);
          if (next.doneAt) throw new Error(`task ${next.id} is finished`);
          const lower = all.filter((o) => o !== t && o.section === next.section && o.order < next.order).map((o) =>
            o.order
          );
          const prev = lower.length ? Math.max(...lower) : next.order - 2;
          return { section: next.section, group: next.group, order: (prev + next.order) / 2 };
        });
      },
    },
    done: {
      description: "Finish a task: it leaves the list, and tasks that waited for it can start",
      arguments: One,
      execute: (args: z.infer<typeof One>, ctx: C) =>
        change(ctx, args.id, () => ({ doneAt: new Date().toISOString() })),
    },
    reopen: {
      description: "Put a finished task back where it was",
      arguments: One,
      execute: (args: z.infer<typeof One>, ctx: C) => change(ctx, args.id, () => ({ doneAt: null })),
    },
    handover: {
      description: "Overwrite the handover, or replace one piece of it",
      arguments: Handover,
      execute: async (args: z.infer<typeof Handover>, ctx: C) => {
        const was = await ctx.readResource("handover") as z.infer<typeof HandoverSchema> | null;
        fresh("the handover", args.seen, was?.writtenAt);
        const text = changed(was?.text ?? "", args.text, args.oldText, args.newText);
        const handle = await ctx.writeResource("handover", "handover", { text, writtenAt: new Date().toISOString() });
        // The list goes with it, so that the report of this run shows everything.
        const { dataHandles } = await save(ctx, await read(ctx), []);
        return { dataHandles: [handle, ...dataHandles] };
      },
    },
    box: {
      description: "Add a box to the flowchart, or change only what is given of one that is there",
      arguments: OneBox,
      execute: (args: z.infer<typeof OneBox>, ctx: C) => setBoxes(ctx, [args]),
    },
    boxMany: {
      description: "Add or change several boxes at once",
      arguments: ManyBoxes,
      execute: (args: z.infer<typeof ManyBoxes>, ctx: C) => setBoxes(ctx, args.boxes),
    },
    removeBox: {
      description: "Take a box off the flowchart, with the arrows to it",
      arguments: BySlug,
      execute: async (args: z.infer<typeof BySlug>, ctx: C) => {
        const boxes = await all(ctx, "box", BoxSchema);
        if (!boxes.some((b) => b.id === args.id)) throw new Error(`there is no box ${args.id}`);
        const dataHandles = [];
        for (const b of boxes) {
          const to = b.to.filter((t) => t.id !== args.id);
          if (b.id !== args.id && to.length < b.to.length) {
            dataHandles.push(
              await ctx.writeResource("box", `box-${b.id}`, { ...b, to, changedAt: new Date().toISOString() }),
            );
          }
        }
        await ctx.dataRepository.delete(ctx.modelType, ctx.modelId, `box-${args.id}`);
        return { dataHandles };
      },
    },
    view: {
      description: "Add a tab to the page, or change only what is given of one that is there",
      arguments: OneView,
      execute: async ({ before: next, oldText, newText, seen, ...w }: z.infer<typeof OneView>, ctx: C) => {
        const views = await all(ctx, "view", ViewSchema);
        const was = views.find((v) => v.id === w.id);
        fresh(`tab ${w.id}`, seen, was?.changedAt);
        if (!was && !(w.title && w.layout)) {
          throw new Error(`there is no tab ${w.id}; a new one needs a title and a layout`);
        }
        const v: View = {
          title: "",
          layout: "text",
          sections: [],
          handover: false,
          file: "",
          folder: "",
          order: Math.max(0, ...views.map((o) => o.order)) + 1,
          ...was,
          ...w,
          text: changed(was?.text ?? "", w.text, oldText, newText),
          changedAt: new Date().toISOString(),
        };
        if (next) v.order = before(views, v.id, next, "tab");
        return { dataHandles: [await ctx.writeResource("view", `view-${v.id}`, v)] };
      },
    },
    removeView: {
      description: "Take a tab off the page; what it showed stays",
      arguments: BySlug,
      execute: async (args: z.infer<typeof BySlug>, ctx: C) => {
        if (!(await all(ctx, "view", ViewSchema)).some((v) => v.id === args.id)) {
          throw new Error(`there is no tab ${args.id}`);
        }
        await ctx.dataRepository.delete(ctx.modelType, ctx.modelId, `view-${args.id}`);
        return { dataHandles: [] };
      },
    },
  },
};
