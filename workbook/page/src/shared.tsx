// What every layout uses: the plan itself, running a method, markdown, and one editor.
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useAppLink, useDataChanges, useMethodRun, useRepoFiles, useRequest, useSwamp, useUnsavedChanges } from "@swamp-club/app-sdk/react";
import { Button, Textarea, toast } from "@swamp-club/ui";
import { mention, type Plan, planOf } from "./data.ts";

type Shared = { plan: Plan; paths: string[]; canWrite: boolean; busy: boolean; run(method: string, inputs: Record<string, unknown>): Promise<boolean> };
const Ctx = createContext<Shared | null>(null);
export const usePlan = () => useContext(Ctx)!;

export function PlanProvider({ children }: { children: ReactNode }) {
  const { app } = useSwamp();
  const book = app.methods[0]?.behavior ?? "workbook"; // the one app.yaml names
  const { data, error, refetch } = useRequest("data.query", { predicate: `modelName == ${JSON.stringify(book)} && specName in ["task", "box", "view", "open", "handover"]`, limit: 10_000 });
  const { version } = useDataChanges({ behaviors: [book] });
  useEffect(() => {
    if (version > 0) refetch();
  }, [version, refetch]);
  const { files } = useRepoFiles();
  const method = useMethodRun();
  const [running, setRunning] = useState(0);
  const plan = useMemo(() => data && planOf(data.data.results), [data]);
  const paths = useMemo(() => (files ?? []).map((f) => f.path), [files]);

  if (!plan) return <p className="p-6 text-muted-foreground">{error ? `The workbook could not be read: ${error}` : "Loading the workbook…"}</p>;
  const run: Shared["run"] = async (methodName, inputs) => {
    setRunning((n) => n + 1);
    try {
      await method.run({ modelIdOrName: book, methodName, inputs });
      refetch();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setRunning((n) => n - 1);
    }
  };
  return (
    <Ctx.Provider value={{ plan, paths, run, canWrite: !app.local, busy: running > 0 }}>
      {data?.data.limited && <p role="status" className="bg-muted px-4 py-2 text-sm">This workbook has more records than the page can read, so some are missing here.</p>}
      {children}
    </Ctx.Provider>
  );
}

export function Go({ to, children, ...rest }: { to: string; children: ReactNode; className?: string; "aria-current"?: "page" | "true"; title?: string }) {
  return <a {...rest} {...useAppLink(to)}>{children}</a>;
}

const parts: Components = {
  a({ href, children }) {
    const { plan, paths } = usePlan();
    if (href && /^https?:\/\//.test(href)) return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
    const to = href && mention(href, plan.views, paths);
    return to ? <Go to={to}>{children}</Go> : <>{children}</>;
  },
  code({ className, children }) {
    const { plan, paths } = usePlan();
    const text = String(children);
    const to = className || text.includes("\n") ? null : mention(text, plan.views, paths);
    return to ? <Go to={to}><code>{children}</code></Go> : <code className={className}>{children}</code>;
  },
  table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
  img: ({ alt }) => <>{alt}</>,
};
/** Raw HTML in the text is shown as text, never run. */
export const Md = ({ children }: { children: string }) => (
  <div className="md"><Markdown remarkPlugins={[remarkGfm]} components={parts}>{children}</Markdown></div>
);

/** The new text, and the version the writing began from: a change made since is never overwritten. */
type Save = (text: string, seen: string | undefined) => Promise<boolean>;

/** Text that turns into an editor. `save` says whether it went well. */
export function Editable({ text, seen, save, empty = "Nothing written yet.", extra, begin }: {
  text: string; seen?: string; save: Save; empty?: string; extra?: ReactNode; begin?(): void;
}) {
  const { canWrite, busy } = usePlan();
  const [draft, setDraft] = useState<string | null>(null);
  const [from, setFrom] = useState({ text, seen });
  useUnsavedChanges(draft !== null && draft !== from.text);
  if (draft === null) {
    return (
      <>
        {canWrite && <div className="mb-4 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => { begin?.(); setFrom({ text, seen }); setDraft(text); }}>Edit text</Button>{extra}
        </div>}
        {text ? <Md>{text}</Md> : <p className="text-muted-foreground">{empty}</p>}
      </>
    );
  }
  const done = async () => {
    if (draft === from.text || await save(draft, from.seen)) setDraft(null);
  };
  return (
    <div className="flex flex-col gap-3">
      {seen !== from.seen && <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">This was changed elsewhere since you began. Copy what you need, cancel, and edit the new text.</p>}
      <Textarea aria-label="Text, in markdown" className="min-h-80 font-mono text-sm" value={draft} autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void done(); }} />
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={done}>Save</Button>
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
      </div>
    </div>
  );
}

/** A title that can be clicked to change it. */
export function Title({ text, seen, save }: { text: string; seen: string; save: Save }) {
  const { canWrite } = usePlan();
  const [from, setFrom] = useState({ text, seen });
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <h2 className="text-2xl leading-tight font-semibold text-balance">
        {canWrite ? <button type="button" title="Change the title" className="cursor-text text-left hover:underline decoration-dotted underline-offset-4" onClick={() => { setFrom({ text, seen }); setDraft(text); }}>{text}</button> : text}
      </h2>
    );
  }
  const done = async () => {
    const next = draft.trim();
    if (!next || next === from.text || await save(next, from.seen)) setDraft(null);
  };
  return <input aria-label="Title" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={done}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setDraft(null); }}
    className="w-full rounded-md border border-input bg-card px-2 py-1 text-2xl font-semibold" />;
}

/** A list beside what is picked from it. On a phone, one of the two. */
export function Split({ side, main, picked, back }: { side: ReactNode; main: ReactNode; picked: boolean; back: string }) {
  return (
    <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)]">
      <div className={`min-h-0 overflow-y-auto border-r p-4 ${picked ? "hidden md:block" : ""}`}>{side}</div>
      <div className={`min-h-0 overflow-y-auto p-6 ${picked ? "" : "hidden md:block"}`}>
        <Go to={back} className="mb-4 inline-block text-sm text-muted-foreground md:hidden">← Back to the list</Go>
        {main}
      </div>
    </div>
  );
}
