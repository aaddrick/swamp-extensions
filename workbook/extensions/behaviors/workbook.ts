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
const seen = z.string().optional().describe(
  "the time of the version you read, empty if there was none; refused if it changed since",
);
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
  collective: Slug.default("aaddrick").describe("installs from before this field had the page under @aaddrick"),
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
  collective: Slug.optional().describe("the page is called @<collective>/<name>-workbook; `local` if left out"),
  files: z.array(
    z.string().regex(/^[^/\\[\]{}!][^\\[\]{}!]*$/, "a path from the repo's root, with only * ? and ** as wildcards")
      .refine((f) => !f.split("/").some((p) => p === "" || p === "." || p === ".."), "no empty, . or .. parts"),
  ).max(50).optional().describe("which files the page may read, e.g. docs/**/*.md; none if left out"),
  server: z.string().regex(/^(ws|http)s?:\/\/[\w.:/[\]-]+$/).or(z.literal("")).optional().describe(
    "the address of the repo's swamp serve, if it has one; empty to forget it",
  ),
});
const BackupSchema = z.object({
  file: z.string().describe("the newest backup"),
  records: z.number().int(),
  written: z.boolean().describe("false if nothing changed since that backup, so no new file was needed"),
  removed: z.array(z.string()).describe("older backups deleted because there were more than `keep`"),
  checkedAt: z.string(),
});
const Backup = z.object({
  folder: z.string().min(1).describe(
    "where the files go, one folder per workbook: a full path, one from your home folder (~/backups/shop), or one from the repo's root",
  ),
  keep: z.number().int().min(1).default(30).describe(
    "how many files to keep; a file is written only if something changed",
  ),
});
const PAGE = ["index.html", "assets/page.js", "assets/page.css"];
const [BEGIN, END] = ["<!-- BEGIN workbook", "<!-- END workbook -->"];
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const appName = (w: { collective: string; name: string }) => `@${w.collective}/${w.name}-workbook`;

/** The page's app.yaml in a repo. A copy per repo, since swamp's menu shows only its title and name. */
const appYaml = (w: z.infer<typeof InstalledSchema>, behavior: string) =>
  `# Written by \`${behavior} install\`: run that again instead of editing this.
name: ${JSON.stringify(appName(w))}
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

/** The records in one text that `restore` takes; the same records always give the same text. */
async function everything(ctx: C): Promise<{ text: string; records: number }> {
  const byId = <T extends { id: string | number }>(l: T[]) => l.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const was = await ctx.readResource("handover");
  const w: z.infer<typeof Everything> = {
    sections: byId(await all(ctx, "section", SectionSchema)),
    tasks: byId(await read(ctx)),
    boxes: byId(await all(ctx, "box", BoxSchema)),
    views: byId(await all(ctx, "view", ViewSchema)),
    handover: was ? HandoverSchema.parse(was) : null,
  };
  const records = w.sections.length + w.tasks.length + w.boxes.length + w.views.length + (w.handover ? 1 : 0);
  return { text: JSON.stringify(w, null, 1) + "\n", records };
}

/** The repo's folder as a name: plain lowercase words joined by hyphens, or nothing. */
const repoName = (repoDir: string) =>
  repoDir.replace(/[\\/]+$/, "").replace(/^.*[\\/]/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(
    /^-|-$/g,
    "",
  );

/** A full path for `~/…`, a path from the repo's root, or a full one. */
export function folderPath(folder: string, repoDir: string, home: () => string | undefined): string {
  const f = folder.replace(/(?<=.)[\\/]+$/, "");
  if (/^~([\\/]|$)/.test(f)) {
    const at = home();
    if (!at) throw new Error("your home folder isn't known here: give a full path");
    return at + f.slice(1);
  }
  if (f.startsWith("~")) throw new Error(`${f}: only ~/ is understood, not another person's home`);
  return /^([\\/]|[A-Za-z]:[\\/])/.test(f) ? f : `${repoDir}/${f}`;
}

/** What a session has to know before it loads the skill. */
const guide = (w: z.infer<typeof InstalledSchema>, behavior: string) =>
  `${BEGIN}: written by \`${behavior} install\`, run that again instead of editing -->
## Workbook

This project's tasks, handover and flowchart are records of swamp behavior \`${behavior}\`, not files.

- At the start of a session, read the open tasks and the handover:
  \`swamp data query 'modelName == "${behavior}" && name == "open"' --select attributes.list\`
  \`swamp data query 'modelName == "${behavior}" && name == "handover"' --select attributes.text\`
  If there is no record \`open\` at all, this checkout doesn't have the workbook's data, which isn't
  in git: ask, and don't start a new one.
- Change them with the commands in the \`workbook\` skill${
    w.server && `, with \`--server ${w.server}\``
  }. Keep them up to
  date without being asked: tasks and flowchart as work is finished or changed, the handover at
  the end of a session. No secrets in them.
- People read and change the same records on the page: ${w.page}
${END}`;

/**
 * The text with the block in place of an earlier one, or at the end. Only whole lines count as
 * the block's first and last, so that a text that mentions them is left alone.
 */
export function withGuide(text: string, block: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n", own = block.replaceAll("\n", eol);
  const starts = [...text.matchAll(/^<!-- BEGIN workbook: written by .*-->\r?$/gm)];
  const ends = [...text.matchAll(/^<!-- END workbook -->\r?$/gm)];
  if (!starts.length && !ends.length) return `${text.trimEnd()}${text.trim() ? eol + eol : ""}${own}${eol}`;
  if (starts.length !== 1 || ends.length !== 1 || ends[0].index < starts[0].index) {
    throw new Error(
      "the lines that begin and end the Workbook part should be there once each: remove what is left of it and run install again",
    );
  }
  return text.slice(0, starts[0].index) + own + text.slice(ends[0].index + END.length);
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
  if (seen !== undefined && seen !== (now ?? "")) {
    throw new Error(`${what} was changed since you read it: read it again`);
  }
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

/**
 * Puts `item` just before another one and gives back what has to be written: usually only
 * `item`, halfway between its neighbours. Halving can't go on forever: once there is no room
 * left, all of them get whole numbers again.
 */
function putBefore<T extends { id: string | number; order: number }>(
  all: T[],
  item: T,
  next: T["id"],
  what: string,
): T[] {
  const others = all.filter((o) => o.id !== item.id).sort(byOrder);
  const i = others.findIndex((o) => o.id === next);
  if (i < 0) throw new Error(`there is no other ${what} ${next}`);
  const above = i ? others[i - 1].order : others[i].order - 2, order = (above + others[i].order) / 2;
  if (order - above > 1e-6) return [{ ...item, order }];
  return others.toSpliced(i, 0, item).map((o, n) => ({ ...o, order: n + 1 }));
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
  ctx.logger.info("Wrote {tasks} tasks; {open} are open", { tasks: ids.length, open: open.length });
  return { dataHandles };
}

async function change(ctx: C, id: number, how: (t: Task, all: Task[]) => Partial<Task>) {
  const tasks = await read(ctx);
  const t = find(tasks, id);
  const now = how(t, tasks);
  // Only its place: that doesn't outdate what someone read.
  Object.assign(t, now, "order" in now ? {} : { changedAt: new Date().toISOString() });
  return save(ctx, tasks, [id]);
}

async function moveBefore(ctx: C, id: number, before: number) {
  const tasks = await read(ctx);
  const next = find(tasks, before);
  if (next.doneAt) throw new Error(`task ${before} is finished`);
  const t = { ...find(tasks, id) }, open = tasks.filter((o) => o.section === next.section && !o.doneAt && o.id !== id);
  const above = open.sort(byOrder)[open.indexOf(next) - 1];
  // Between two groups it stays with its own.
  if (t.section !== next.section || above?.group !== t.group) t.group = next.group;
  t.section = next.section;
  const write = putBefore(tasks.filter((o) => o.section === next.section), t, before, "task");
  return save(ctx, tasks.map((o) => write.find((n) => n.id === o.id) ?? o), write.map((o) => o.id));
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

/** One box to a place, and arrows only to boxes that are there. */
function checkBoxes(boxes: Box[]) {
  const places = new Map<string, string>(), ids = new Set(boxes.map((b) => b.id));
  for (const b of boxes) {
    const place = `column ${b.column}, row ${b.row}`, other = places.get(place);
    if (other) throw new Error(`${b.id} and ${other} would both be at ${place}`);
    places.set(place, b.id);
    for (const t of b.to) if (!ids.has(t.id)) throw new Error(`${b.id} leads to ${t.id}, which isn't there`);
  }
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
  for (
    const [what, items] of [["tabs", w.views], ["boxes", w.boxes], ["sections", w.sections], [
      "tasks",
      w.tasks,
    ]] as const
  ) {
    const ids = items.map((o) => o.id), twice = ids.find((id, i) => ids.indexOf(id) !== i);
    if (twice !== undefined) throw new Error(`two ${what} would be called ${twice}`);
  }
  checkBoxes(w.boxes);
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
  checkBoxes([...boxes.values()]);
  const dataHandles = [];
  for (const id of write) dataHandles.push(await ctx.writeResource("box", `box-${id}`, boxes.get(id)!));
  ctx.logger.info("Wrote boxes {ids}", { ids: [...write].join(", ") });
  return { dataHandles };
}

/** The workbook behavior: every method and what it stores. */
export const behavior = {
  type: "@aaddrick/workbook",
  version: "2026.12.22.3",
  upgrades: [{
    toVersion: "2026.12.22.2",
    description: "Adds install",
    upgradeAttributes: (old: Record<string, unknown>) => old,
  }, {
    toVersion: "2026.12.22.3",
    description: "Adds backup",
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
    backup: {
      description: "The last backup: where it is and what it did",
      schema: BackupSchema,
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
        const name = args.name ?? was?.name ?? repoName(ctx.repoDir);
        if (!name) throw new Error(`"${folder}" gives no name of plain letters and digits: give one with name`);
        const server = args.server ?? was?.server ?? "";
        const collective = args.collective ?? was?.collective ?? (was ? "aaddrick" : "local");
        const w = {
          name,
          collective,
          title,
          server,
          files: args.files ?? was?.files ?? [],
          installedAt: new Date().toISOString(),
          page: `${server.replace(/^ws/, "http").replace(/\/$/, "")}/apps/${appName({ collective, name })}`,
        };
        const exists = (path: string) => Deno.stat(path).then(() => true, () => false);
        const at = (path: string) => `${ctx.repoDir}/${path}`;
        const doc = await exists(at("CLAUDE.md")) || !await exists(at("AGENTS.md")) ? "CLAUDE.md" : "AGENTS.md";
        // Everything that can go wrong comes before the first write.
        const me = ctx.definition.name, folderOf = (n: string) => `extensions/apps/${n}-workbook`;
        let mine = "";
        if (await exists(at(doc))) {
          try {
            mine = DECODER.decode(await Deno.readFile(at(doc)));
          } catch {
            throw new Error(`${doc} isn't UTF-8 text, and writing to it would damage it: convert it first`);
          }
        }
        const app = at(folderOf(name));
        const yaml = await exists(`${app}/app.yaml`) ? await Deno.readTextFile(`${app}/app.yaml`) : "";
        for (
          const [where, other] of [
            [doc, mine.match(/^<!-- BEGIN workbook: written by `(.+) install`/m)?.[1]],
            [folderOf(name), yaml.match(/^ {2}- behavior: "(.+)"$/m)?.[1]],
          ]
        ) {
          if (other && other !== me) {
            throw new Error(
              `${where} belongs to workbook ${other}, and a repo has room for one: to replace it, remove its Workbook part from ${doc} and the folder ${
                folderOf(name)
              }`,
            );
          }
        }
        const text = withGuide(mine, guide(w, me));
        const page = await Promise.all(PAGE.map((f) => Deno.readFile(ctx.extensionFile(`page/dist/${f}`))));
        await Deno.mkdir(`${app}/dist/assets`, { recursive: true });
        for (const [i, f] of PAGE.entries()) await Deno.writeFile(`${app}/dist/${f}`, page[i]);
        await Deno.writeTextFile(`${app}/app.yaml`, appYaml(w, me));
        await Deno.writeTextFile(at(doc), text);
        ctx.logger.info("Wrote {app} and the Workbook part of {doc}. A person enables the page: {approve}", {
          app: folderOf(name),
          doc,
          approve: `swamp app approve ${appName(w)}${server && ` --server ${server}`}`,
        });
        if (was && was.name !== name) {
          ctx.logger.info("The page under the old name is still in {old}: delete it", {
            old: folderOf(was.name),
          });
        }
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
        const slug = (path: string, i: number) =>
          name(path).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `documents-${i + 1}`;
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
          ...folders.map((folder, i) => tab({ id: slug(folder, i), title: titled(folder), layout: "files", folder })),
          ...(file ? [tab({ id: slug(file, folders.length), title: titled(file), layout: "text", file })] : []),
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
    backup: {
      description:
        "Write every record to a file that `restore` takes, if anything changed since the last one, and keep the newest few",
      arguments: Backup,
      execute: async (args: z.infer<typeof Backup>, ctx: C) => {
        const { text, records } = await everything(ctx);
        // An empty workbook is more likely lost than meant: it must not push real backups out.
        if (!records) throw new Error("this workbook has no records, so there is nothing to back up");
        const folder = folderPath(args.folder, ctx.repoDir, () => Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE"));
        await Deno.mkdir(folder, { recursive: true });
        // Only files with exactly this name are ever read or deleted.
        const start = `${repoName(ctx.repoDir) || "repo"}-${ctx.definition.name}-`, stamp = /^\d{8}T\d{9}Z\.json$/;
        const names = async () => {
          const found: string[] = [];
          for await (const f of Deno.readDir(folder)) {
            if (f.isFile && f.name.startsWith(start) && stamp.test(f.name.slice(start.length))) found.push(f.name);
          }
          return found.sort();
        };
        const newest = (await names()).at(-1), checkedAt = new Date().toISOString();
        const written = !newest || await Deno.readTextFile(`${folder}/${newest}`) !== text;
        const file = written ? `${start}${checkedAt.replace(/[-:.]/g, "")}.json` : newest;
        if (written) {
          // Under another name until it is whole, so that a half-written file never counts as a backup.
          const part = `${folder}/${file}.part`;
          try {
            await Deno.writeTextFile(part, text, { mode: 0o600 });
            if (await Deno.readTextFile(part) !== text) throw new Error(`${part} doesn't read back as it was written`);
            await Deno.rename(part, `${folder}/${file}`);
          } catch (e) {
            await Deno.remove(part).catch(() => {});
            throw e;
          }
        }
        // Never the current one, also when the clock went back and its name sorts first.
        const removed = (await names()).slice(0, -args.keep).filter((f) => f !== file);
        for (const f of removed) await Deno.remove(`${folder}/${f}`);
        ctx.logger.info(written ? "Backed up {records} records to {file}" : "Nothing changed since {file}", {
          records,
          file: `${folder}/${file}`,
        });
        const w = { file: `${folder}/${file}`, records, written, removed, checkedAt };
        return { dataHandles: [await ctx.writeResource("backup", "backup", w)] };
      },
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
        const write = next ? putBefore(sections, s, next, "section") : [s];
        const tasks = await read(ctx), handles = [];
        for (const o of write) handles.push(await ctx.writeResource("section", `section-${o.id}`, o));
        const kept = sections.filter((o) => !write.some((n) => n.id === o.id));
        const { dataHandles } = await save(ctx, tasks, [], [...kept, ...write].sort(byOrder));
        return { dataHandles: [...handles, ...dataHandles] };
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
        if (args.section) {
          const section = args.section;
          return change(ctx, args.id, (_t, all) => ({ section, order: last(all, section) + 1 }));
        }
        return moveBefore(ctx, args.id, args.before!);
      },
    },
    done: {
      description: "Finish a task: it leaves the list, and tasks that waited for it can start",
      arguments: One,
      execute: (args: z.infer<typeof One>, ctx: C) =>
        change(ctx, args.id, (t) => ({ doneAt: t.doneAt ?? new Date().toISOString() })),
    },
    reopen: {
      description: "Put a finished task back where it was",
      arguments: One,
      execute: (args: z.infer<typeof One>, ctx: C) => change(ctx, args.id, () => ({ doneAt: null })),
    },
    removeTask: {
      description:
        "Delete a task and its earlier versions, for one that should never have been there; `done` is for finished ones",
      arguments: One,
      execute: async (args: z.infer<typeof One>, ctx: C) => {
        const tasks = await read(ctx), boxes = await all(ctx, "box", BoxSchema), changedAt = new Date().toISOString();
        find(tasks, args.id);
        const rest = tasks.filter((t) => t.id !== args.id);
        const waited = rest.filter((t) => t.after.includes(args.id));
        for (const t of waited) Object.assign(t, { after: t.after.filter((a) => a !== args.id), changedAt });
        const { dataHandles } = await save(ctx, rest, waited.map((t) => t.id));
        for (const b of boxes.filter((b) => b.tasks.includes(args.id))) {
          const tasks = b.tasks.filter((t) => t !== args.id);
          dataHandles.push(await ctx.writeResource("box", `box-${b.id}`, { ...b, tasks, changedAt }));
        }
        await ctx.dataRepository.delete(ctx.modelType, ctx.modelId, `task-${args.id}`);
        ctx.logger.info("Removed task {id}", { id: args.id });
        return { dataHandles };
      },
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
        ctx.logger.info("Removed box {id}", { id: args.id });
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
        if (w.sections?.length) {
          const there = (await readSections(ctx)).map((s) => s.id), no = w.sections.find((s) => !there.includes(s));
          if (no) throw new Error(`there is no section ${no}; there are: ${there.join(", ")}`);
        }
        // A tab's text and its place are changed apart: moving it doesn't outdate what someone read.
        const moved = was && Object.keys(w).length === 1 && oldText === undefined && newText === undefined;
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
          changedAt: moved ? was.changedAt : new Date().toISOString(),
        };
        const dataHandles = [];
        for (const o of next ? putBefore(views, v, next, "tab") : [v]) {
          dataHandles.push(await ctx.writeResource("view", `view-${o.id}`, o));
        }
        ctx.logger.info("Wrote tab {id}", { id: v.id });
        return { dataHandles };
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
        ctx.logger.info("Removed tab {id}", { id: args.id });
        return { dataHandles: [] };
      },
    },
  },
};
