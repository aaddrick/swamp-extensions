import { useState } from "react";
import { useSwamp } from "@swamp-club/app-sdk/react";
import { Badge, Button, Input, NativeSelect, NativeSelectOption } from "@swamp-club/ui";
import { address, type View } from "./data.ts";
import { Editable, Go, Md, Split, Title, usePlan } from "./shared.tsx";

export function TaskList({ view, item }: { view: View; item: string }) {
  const { plan, run, canWrite, busy } = usePlan();
  const { navigate } = useSwamp();
  const [find, setFind] = useState("");
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  const wanted = find.trim().toLowerCase();
  const sections = plan.open.sections.filter((s) => !view.sections.length || view.sections.includes(s.id));
  const shown = plan.open.tasks.filter((t) => sections.some((s) => s.id === t.section) &&
    (!wanted || `${t.id} ${t.title} ${plan.tasks.get(t.id)?.body}`.toLowerCase().includes(wanted)));
  const finished = [...plan.tasks.values()].filter((t) => t.doneAt).sort((a, b) => b.doneAt!.localeCompare(a.doneAt!));
  const picked = Number(item) || shown[0]?.id;
  const link = (id: number) => address(view.id, id);
  const drop = (target: { before: number } | { section: string }) => {
    if (drag !== null && !("before" in target && target.before === drag)) void run("move", { id: drag, ...target });
    setDrag(null), setOver(null);
  };
  const add = async (section: string, title: string) => {
    if (!title.trim() || await run("add", { title: title.trim(), section })) setAdding(null);
  };

  const side = (
    <>
      {view.text && <div className="mb-4 text-sm"><Md>{view.text}</Md></div>}
      <Input type="search" placeholder="Search tasks" aria-label="Search tasks" value={find} onChange={(e) => setFind(e.target.value)} />
      {sections.map((s) => {
        const tasks = shown.filter((t) => t.section === s.id);
        if (wanted && !tasks.length) return null;
        return (
          <section key={s.id} className="mt-6">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h2 className="font-semibold">{s.title} <span className="font-normal text-muted-foreground tabular-nums">{tasks.length}</span></h2>
              {canWrite && !wanted && <Button size="sm" variant="ghost" aria-label={`Add a task to ${s.title}`} onClick={() => setAdding(s.id)}>Add</Button>}
            </div>
            {adding === s.id && <Input autoFocus aria-label="Title of the new task" placeholder="Title, then Enter" className="mb-2" disabled={busy}
              onKeyDown={(e) => { if (e.key === "Enter") void add(s.id, e.currentTarget.value); if (e.key === "Escape") setAdding(null); }} />}
            <ol>
              {!tasks.length && s.note && <li className="px-2 text-sm text-muted-foreground">Nothing here: {s.note}.</li>}
              {tasks.map((t, i) => (
                <li key={t.id} draggable={canWrite && !wanted}
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(t.id)); setDrag(t.id); }}
                  onDragEnd={() => { setDrag(null); setOver(null); }}
                  onDragOver={(e) => { if (drag !== null) e.preventDefault(), setOver(`t${t.id}`); }}
                  onDrop={(e) => { e.preventDefault(); drop({ before: t.id }); }}
                  className={`border-t-2 ${over === `t${t.id}` && drag !== t.id ? "border-primary" : "border-transparent"} ${drag === t.id ? "opacity-40" : ""}`}>
                  {t.group && t.group !== tasks[i - 1]?.group && <p className="mt-3 mb-1 px-2 text-xs font-medium text-muted-foreground">{t.group}</p>}
                  <Go to={link(t.id)} aria-current={picked === t.id ? "true" : undefined}
                    className="flex gap-3 rounded-md px-2 py-1.5 hover:bg-muted aria-[current]:bg-muted aria-[current]:font-medium">
                    <span className="w-6 shrink-0 text-right text-muted-foreground tabular-nums">{t.id}</span>
                    <span className="min-w-0 flex-1">{t.title}
                      {t.blockedBy.length > 0 && <span className="block text-xs font-normal text-muted-foreground">waits for {t.blockedBy.join(", ")}</span>}
                    </span>
                  </Go>
                </li>
              ))}
              {drag !== null && (
                <li onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDrop={(e) => { e.preventDefault(); drop({ section: s.id }); }}
                  className={`mt-1 rounded-md border border-dashed px-2 py-1.5 text-sm text-muted-foreground ${over === s.id ? "border-primary" : ""}`}>To the end</li>
              )}
            </ol>
          </section>
        );
      })}
      {wanted && !shown.length && <p className="mt-6 text-muted-foreground">No task matches.</p>}
      {!wanted && !view.sections.length && finished.length > 0 && (
        <details className="mt-8">
          <summary className="cursor-pointer text-muted-foreground">Finished ({finished.length})</summary>
          {finished.map((t) => <Go key={t.id} to={link(t.id)} className="flex gap-3 rounded-md px-2 py-1.5 text-muted-foreground hover:bg-muted">
            <span className="w-6 shrink-0 text-right tabular-nums">{t.id}</span>{t.title}</Go>)}
        </details>
      )}
    </>
  );
  return <Split side={side} picked={!!item} back={address(view.id)}
    main={<TaskDetail key={picked} id={picked} link={link} leave={() => navigate(address(view.id))}
      begin={() => { if (!item && picked) navigate(link(picked), { replace: true }); }} />} />;
}

function TaskDetail({ id, link, leave, begin }: { id: number | undefined; link(id: number): string; leave(): void; begin(): void }) {
  const { plan, run, busy } = usePlan();
  const t = id === undefined ? undefined : plan.tasks.get(id);
  if (!t) return <p className="text-muted-foreground">{id ? `There is no task ${id}.` : "No tasks yet."}</p>;
  const listed = plan.open.tasks.filter((o) => o.section === t.section);
  const i = listed.findIndex((o) => o.id === t.id);
  const next = plan.open.tasks.filter((o) => o.blockedBy.includes(t.id));
  const names = (ids: number[]) => ids.map((n, k) => (
    <span key={n}>{k > 0 && ", "}<Go to={link(n)} className="underline underline-offset-2">{n}. {plan.tasks.get(n)?.title}</Go>{plan.tasks.get(n)?.doneAt && " (finished)"}</span>
  ));
  return (
    <article className="max-w-3xl">
      <p className="mb-1 flex items-center gap-2 text-sm text-muted-foreground">Task {t.id}{t.group && ` · ${t.group}`}{t.doneAt && <Badge variant="secondary">Finished {t.doneAt.slice(0, 10)}</Badge>}</p>
      <Title text={t.title} seen={t.changedAt} save={(title, seen) => run("edit", { id: t.id, title, seen })} />
      {(t.after.length > 0 || next.length > 0) && <div className="mt-3 flex flex-col gap-1 text-sm">
        {t.after.length > 0 && <p><span className="text-muted-foreground">Waits for </span>{names(t.after)}</p>}
        {next.length > 0 && <p><span className="text-muted-foreground">Holds up </span>{names(next.map((o) => o.id))}</p>}
      </div>}
      <div className="mt-4"><Editable text={t.body} seen={t.changedAt} begin={begin} save={(body, seen) => run("edit", { id: t.id, body, seen })}
        extra={t.doneAt
          ? <Button size="sm" disabled={busy} onClick={() => run("reopen", { id: t.id })}>Reopen</Button>
          : <>
            <Button size="sm" disabled={busy} onClick={async () => { if (await run("done", { id: t.id })) leave(); }}>Finish</Button>
            <Button size="sm" variant="outline" disabled={busy || i < 1} onClick={() => run("move", { id: t.id, before: listed[i - 1].id })}>Move up</Button>
            <Button size="sm" variant="outline" disabled={busy || i < 0 || i > listed.length - 2}
              onClick={() => run("move", listed[i + 2] ? { id: t.id, before: listed[i + 2].id } : { id: t.id, section: t.section })}>Move down</Button>
            <NativeSelect aria-label="Section" size="sm" value={t.section} disabled={busy} onChange={(e) => run("move", { id: t.id, section: e.target.value })}>
              {plan.open.sections.map((s) => <NativeSelectOption key={s.id} value={s.id}>{s.title}</NativeSelectOption>)}
            </NativeSelect>
          </>} /></div>
    </article>
  );
}
