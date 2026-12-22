// The page's logic without React. Everything shown is a record of a workbook behavior
// or an md file; nothing here or in the components names a task, a box or a tab.
// The types are the ones in extensions/behaviors/workbook.ts, which this build can't
// import; workbook_test.ts there fails to compile when they differ.
export type Task = {
  id: number; title: string; body: string; section: string; group: string; after: number[];
  order: number; changedAt: string; doneAt: string | null;
};
export type Box = {
  id: string; title: string; note: string; built: boolean; text: string; tasks: number[];
  column: number; row: number; to: { id: string; label: string; back: boolean }[]; changedAt: string;
};
export type View = {
  id: string; title: string; layout: "list" | "flow" | "text" | "files"; order: number; text: string;
  sections: string[]; handover: boolean; file: string; folder: string; changedAt: string;
};

export type Open = {
  sections: { id: string; title: string; note?: string }[];
  tasks: { id: number; title: string; section: string; group: string; blockedBy: number[] }[];
};
export type Plan = {
  views: View[];
  boxes: Box[];
  /** Finished ones too, by number. */
  tasks: Map<number, Task>;
  open: Open;
  handover: { text: string; writtenAt: string } | null;
};
type Row = { name: string; specName?: string; content?: unknown };

export function planOf(rows: Row[]): Plan {
  const of = <T>(start: string) => rows.filter((r) => r.name.startsWith(start) && r.content).map((r) => r.content as T);
  const one = <T>(name: string) => rows.find((r) => r.name === name)?.content as T | undefined;
  return {
    views: of<View>("view-").sort((a, b) => a.order - b.order),
    boxes: of<Box>("box-").sort((a, b) => a.row - b.row || a.column - b.column),
    tasks: new Map(of<Task>("task-").map((t) => [t.id, t])),
    open: { sections: [], tasks: [], ...one<Partial<Open>>("open") },
    handover: one<{ text: string; writtenAt: string }>("handover") ?? null,
  };
}

/** The app's address: /<tab>/<item>. */
export function place(path: string): { view: string; item: string } {
  const [view = "", ...item] = path.replace(/^\//, "").split("/").map(decodeURIComponent);
  return { view, item: item.join("/") };
}
export const address = (view: string, item: string | number = "") =>
  ["", view, ...(item === "" ? [] : String(item).split("/"))].map(encodeURIComponent).join("/");

/** A file's place in its folder: two files can have the same name. */
export const fileId = (path: string, folder: string) => path.slice(folder.replace(/\/*$/, "/").length).replace(/\.md$/, "");
const inFolder = (path: string, folder: string) => folder !== "" && path.startsWith(folder.replace(/\/*$/, "/")) && path.endsWith(".md");
export const filesOf = (view: View, paths: string[]) => paths.filter((p) => inFolder(p, view.folder)).sort();

/** Where a mention of a document leads: a path, a file name, or a name without .md if it has a hyphen (`video` is also a word). */
export function mention(text: string, views: View[], paths: string[]): string | null {
  const ref = text.replace(/^(\.\.?\/)+/, "").replace(/#.*$/, "");
  if (!/^[\w./-]+$/.test(ref) || !/-|\.md$/.test(ref)) return null;
  const hits = paths.filter((p) => p === ref || p.endsWith(`/${ref}`) || p.endsWith(`/${ref}.md`));
  if (hits.length !== 1) return null;
  const page = views.find((v) => v.layout === "text" && v.file === hits[0]);
  if (page) return address(page.id);
  const list = views.find((v) => v.layout === "files" && inFolder(hits[0], v.folder));
  return list ? address(list.id, fileId(hits[0], list.folder)) : null;
}

/** A line of an md file that names it, and what is under it. */
export function titled(text: string, path: string): { title: string; body: string } {
  const m = text.match(/^# (.+)\n*/);
  return m ? { title: m[1].replace(/`/g, ""), body: text.slice(m[0].length) } : { title: path.replace(/^.*\//, "").replace(/\.md$/, ""), body: text };
}

/** Lines such as "Status: built" under each other stay on lines of their own. */
export const keepLines = (md: string) => md.replace(/\n(?=[A-Z][a-z]+: )/g, "  \n");

/* ---- the flowchart ---- */
export const SIZE = { w: 250, h: 58, dx: 400, dy: 112, left: 205, top: 45 };
export type Arrow = { d: string; label: string; x: number; y: number; middle: boolean; back: boolean; key: string };

export function flow(boxes: Box[]) {
  const { w, h, dx, dy, left, top } = SIZE;
  const at = new Map(boxes.map((b) => [b.id, { x: left + b.column * dx, y: top + b.row * dy, b }]));
  const arrows: Arrow[] = [];
  let lane = 0;
  for (const from of at.values()) {
    for (const t of from.b.to) {
      const to = at.get(t.id);
      if (!to) continue;
      const base = { label: t.label, back: t.back, key: `${from.b.id}>${t.id}` };
      const [a, b] = [from.b, to.b];
      const right = to.x > from.x ? 1 : -1;
      const between = boxes.some((o) => o.column === a.column && o.row > a.row && o.row < b.row);
      if (a.column === b.column && b.row > a.row && !between) {
        arrows.push({ ...base, middle: false, d: `M${from.x},${from.y + h / 2}V${to.y - h / 2}`, x: from.x + 8, y: (from.y + to.y) / 2 + 4 });
      } else if (a.column !== b.column && a.row === b.row) {
        // Two boxes can point at each other: the way back runs lower, with its label under it.
        const y = from.y + (t.back ? 18 : 0);
        arrows.push({ ...base, middle: true, d: `M${from.x + right * w / 2},${y}H${to.x - right * w / 2}`, x: (from.x + to.x) / 2, y: y + (t.back ? 16 : -8) });
      } else if (a.column !== b.column && b.row > a.row) {
        arrows.push({ ...base, middle: true, d: `M${from.x + right * w / 2},${from.y}H${to.x}V${to.y - h / 2}`, x: (from.x + right * w / 2 + to.x) / 2, y: from.y - 8 });
      } else {
        // Up, or past other boxes: along the left side, each on a lane of its own.
        const x = Math.min(from.x, to.x) - w / 2 - 34 - (lane++ % 3) * 14;
        const [y1, y2] = [from.y - 8, to.y + 8];
        arrows.push({ ...base, middle: false, d: `M${from.x - w / 2},${y1}H${x}V${y2}H${to.x - w / 2}`, x: x + 6, y: from.y - dy / 2 + 4 });
      }
    }
  }
  const width = left + Math.max(0, ...boxes.map((b) => b.column)) * dx + w / 2 + 20;
  const height = top + Math.max(0, ...boxes.map((b) => b.row)) * dy + h / 2 + 20;
  return { at, arrows, width, height };
}

/** A box's title on at most two lines; "(…)" goes on the second. */
export function lines(title: string): string[] {
  const m = title.match(/^(.+?) (\(.+\))$/);
  if (m) return [m[1], m[2]];
  if (title.length <= 32) return [title];
  const cut = title.lastIndexOf(" ", Math.ceil(title.length / 2) + 4);
  return cut < 0 ? [title] : [title.slice(0, cut), title.slice(cut + 1)];
}
