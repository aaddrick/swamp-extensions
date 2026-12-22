// The handover and every open task as one page. Attached to @aaddrick/workbook,
// so each change makes it again; read it in swamp's dashboard, or with
//   swamp report get @aaddrick/workbook --model workbook --markdown
import type { Task } from "../behaviors/workbook.ts";

type Open = {
  sections: { id: string; title: string }[];
  tasks: { id: number; title: string; section: string; group: string; blockedBy: number[] }[];
};
type Context = {
  modelType: unknown;
  modelId: string;
  dataRepository: { getContent(type: unknown, id: string, name: string): Promise<Uint8Array | null> };
};

/** Pure: the records in, markdown out. */
export function page(open: Open, bodies: Record<number, string>, handover: string | null): string {
  const out = ["# Tasks"];
  let section = "", group = "";
  for (const t of open.tasks) {
    if (t.section !== section) {
      out.push("", `## ${open.sections.find((s) => s.id === t.section)?.title ?? t.section}`),
        section = t.section,
        group = "";
    }
    if (t.group !== group) out.push("", `### ${t.group || "Other"}`), group = t.group;
    const waits = t.blockedBy.length ? ` *(after ${t.blockedBy.join(", ")})*` : "";
    out.push("", `**${t.id}. ${t.title}**${waits}`);
    if (bodies[t.id]) out.push("", bodies[t.id]);
  }
  // Last, and its headings one level down: it brings its own.
  if (handover) out.push("", "# Handover", "", handover.replace(/^# .*\n+/, ""));
  return out.join("\n") + "\n";
}

/** Tasks and handover as one page of markdown, made again by every change. */
export const report = {
  name: "@aaddrick/workbook",
  description: "The open tasks in order with their text, then the handover",
  scope: "method",
  labels: ["workbook"],
  execute: async (ctx: Context) => {
    const get = async (name: string) => {
      const raw = await ctx.dataRepository.getContent(ctx.modelType, ctx.modelId, name);
      return raw && JSON.parse(new TextDecoder().decode(raw));
    };
    const open: Open = await get("open") ?? { sections: [], tasks: [] };
    const bodies: Record<number, string> = {};
    for (const t of open.tasks) bodies[t.id] = ((await get(`task-${t.id}`)) as Task | null)?.body ?? "";
    return { markdown: page(open, bodies, (await get("handover"))?.text ?? null), json: open };
  },
};
