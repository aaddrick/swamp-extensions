import { expect, test } from "bun:test";
import { address, type Box, fileId, flow, keepLines, lines, mention, place, planOf, titled, type View } from "./data.ts";

const view = (v: Partial<View>) => ({ id: "x", title: "X", layout: "files", order: 1, text: "", sections: [], handover: false, file: "", folder: "", changedAt: "", ...v }) as View;
const box = (id: string, column: number, row: number, to: Box["to"] = []) => ({ id, title: id, column, row, to }) as Box;

test("tabs come in their order, and tasks by number", () => {
  const p = planOf([
    { name: "view-b", content: view({ id: "b", order: 2 }) }, { name: "view-a", content: view({ id: "a", order: 1 }) },
    { name: "task-7", content: { id: 7, title: "T" } }, { name: "open", content: { tasks: [{ id: 7 }] } },
  ]);
  expect(p.views.map((v) => v.id)).toEqual(["a", "b"]);
  expect(p.tasks.get(7)?.title).toBe("T");
  expect(p.open.sections).toEqual([]);
  expect(p.handover).toBeNull();
});

test("an address leads back to its tab and item", () => {
  expect(place(address("tasks", 18))).toEqual({ view: "tasks", item: "18" });
  expect(place(address("docs", "a b/README"))).toEqual({ view: "docs", item: "a b/README" });
  expect(place("/")).toEqual({ view: "", item: "" });
});

test("a mention of a document becomes a link only when it can mean one file", () => {
  const views = [view({ id: "intents", folder: "docs/intents" }), view({ id: "guide", layout: "text", file: "CLAUDE.md" })];
  const paths = ["CLAUDE.md", "docs/intents/a-b.md", "docs/findings/README.md", "docs/x/README.md"];
  for (const s of ["docs/intents/a-b.md", "a-b.md", "a-b", "../intents/a-b.md"]) expect(mention(s, views, paths)).toBe("/intents/a-b");
  expect(mention("CLAUDE.md", views, paths)).toBe("/guide");
  for (const s of ["README.md", "swamp run", "README", "docs/findings/README.md"]) expect(mention(s, views, paths)).toBeNull();
});

test("every arrow is drawn, also up, sideways and past other boxes", () => {
  const f = flow([box("a", 0, 0, [{ id: "b", label: "", back: false }, { id: "c", label: "", back: false }]), box("b", 0, 1), box("c", 0, 2, [{ id: "a", label: "", back: true }, { id: "d", label: "", back: false }]), box("d", 1, 2)]);
  expect(f.arrows.map((a) => a.key)).toEqual(["a>b", "a>c", "c>a", "c>d"]);
  expect(f.arrows[0].d).toMatch(/^M205,74V/);
  expect(new Set(f.arrows.map((a) => a.d)).size).toBe(4);
});

test("only lines that name something keep their break", () => {
  expect(keepLines("Source: a\nStatus: b\nand c")).toBe("Source: a  \nStatus: b\nand c");
});

test("two files with one name have addresses of their own", () => {
  expect(["docs/a/README.md", "docs/b/README.md"].map((p) => fileId(p, "docs"))).toEqual(["a/README", "b/README"]);
  expect(fileId("docs/a/x.md", "docs/a/")).toBe("x");
});

test("titles", () => {
  expect(lines("Rate the families (rating)")).toEqual(["Rate the families", "(rating)"]);
  expect(titled("# A `b`\n\ntext", "docs/a.md")).toEqual({ title: "A b", body: "text" });
  expect(titled("text", "docs/a.md").title).toBe("a");
});
