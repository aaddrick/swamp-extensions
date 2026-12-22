import { useEffect, useMemo, useRef } from "react";
import { useSwamp } from "@swamp-club/app-sdk/react";
import { Button } from "@swamp-club/ui";
import { address, flow, lines, SIZE, type View } from "./data.ts";
import { Editable, Go, Md, Title, usePlan } from "./shared.tsx";

export function Flow({ view, item }: { view: View; item: string }) {
  const { plan, run, canWrite, busy } = usePlan();
  const { navigate } = useSwamp();
  const { at, arrows, width, height } = useMemo(() => flow(plan.boxes), [plan.boxes]);
  const box = plan.boxes.find((b) => b.id === item);
  const list = plan.views.find((v) => v.layout === "list");
  const { w, h } = SIZE;
  // Opened from a link to a box: show it. "nearest" leaves a box that was just clicked where it is.
  const chosen = useRef<SVGGElement>(null);
  useEffect(() => chosen.current?.scrollIntoView({ block: "nearest" }), [item]);
  return (
    <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,32rem)]">
      <div className={`min-h-0 overflow-auto p-4 ${box ? "hidden lg:block" : ""}`}>
        <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="group" aria-label={view.title} className="flow mx-auto">
          <defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" /></marker></defs>
          {arrows.map((a) => (
            <g key={a.key} className={a.back ? "arrow back" : "arrow"}>
              <path d={a.d} markerEnd="url(#head)" />
              <text x={a.x} y={a.y} textAnchor={a.middle ? "middle" : "start"}>{a.label}</text>
            </g>
          ))}
          {[...at.values()].map(({ x, y, b }) => {
            const text = lines(b.title), go = () => navigate(address(view.id, b.id));
            return (
              <g key={b.id} ref={b.id === item ? chosen : undefined} role="button" tabIndex={0} aria-label={`${b.title}, ${b.built ? "built" : "not finished"}`} aria-pressed={b.id === item}
                className={`box ${b.built ? "built" : ""}`} onClick={go}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.preventDefault(), go(); }}>
                <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={10} />
                {text.map((s, i) => <text key={i} x={x} y={y + 5 + (i - (text.length - 1) / 2) * 18} textAnchor="middle" className={i ? "small" : ""}>{s}</text>)}
              </g>
            );
          })}
        </svg>
      </div>
      <aside className={`min-h-0 overflow-y-auto border-l p-6 ${box ? "" : "hidden lg:block"}`}>
        {!box ? (view.text ? <Md>{view.text}</Md> : <p className="text-muted-foreground">Pick a box to read about it.</p>) : (
          <article key={box.id}>
            <Go to={address(view.id)} className="mb-4 inline-block text-sm text-muted-foreground hover:underline">← About this chart</Go>
            <p className="mb-1 text-sm text-muted-foreground">{box.note || (box.built ? "Built" : "Not finished")}</p>
            <Title text={box.title} seen={box.changedAt} save={(title, seen) => run("box", { id: box.id, title, seen })} />
            {box.tasks.length > 0 && list && <p className="mt-3 text-sm"><span className="text-muted-foreground">Tasks </span>
              {box.tasks.map((n, i) => <span key={n}>{i > 0 && ", "}<Go to={address(list.id, n)} className="underline underline-offset-2">{n}. {plan.tasks.get(n)?.title}</Go></span>)}</p>}
            <div className="mt-4">
              <Editable text={box.text} seen={box.changedAt} save={(text, seen) => run("box", { id: box.id, text, seen })}
                extra={canWrite && <Button size="sm" variant="outline" disabled={busy} onClick={() => run("box", { id: box.id, built: !box.built, seen: box.changedAt })}>
                  {box.built ? "Mark as not finished" : "Mark as built"}</Button>} />
            </div>
          </article>
        )}
      </aside>
    </div>
  );
}
