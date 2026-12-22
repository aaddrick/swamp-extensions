import { useState } from "react";
import { useSwamp } from "@swamp-club/app-sdk/react";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, Label, Textarea } from "@swamp-club/ui";
import { address, place, type View } from "./data.ts";
import { Files, Text } from "./Docs.tsx";
import { Flow } from "./Flow.tsx";
import { Go, PlanProvider, usePlan } from "./shared.tsx";
import { TaskList } from "./TaskList.tsx";

const LAYOUTS = { list: TaskList, flow: Flow, files: Files, text: Text };

export const App = () => <PlanProvider><Page /></PlanProvider>;

function Page() {
  const { path } = useSwamp();
  const { plan, canWrite } = usePlan();
  const [editing, setEditing] = useState(false);
  const at = place(path);
  const view = at.view ? plan.views.find((v) => v.id === at.view) : plan.views[0];
  const Layout = view && LAYOUTS[view.layout];
  return (
    <main className="flex h-dvh flex-col">
      <nav aria-label="Tabs" className="flex shrink-0 items-center gap-1 overflow-x-auto border-b bg-card px-3">
        {plan.views.map((v) => <Go key={v.id} to={address(v.id)} aria-current={v === view ? "page" : undefined}
          className="border-b-2 border-transparent px-3 py-3 whitespace-nowrap text-muted-foreground hover:text-foreground aria-[current]:border-primary aria-[current]:font-medium aria-[current]:text-foreground">{v.title}</Go>)}
        {canWrite ? view && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setEditing(true)}>Edit tab</Button>
          : <span className="ml-auto px-3 text-sm whitespace-nowrap text-muted-foreground">Read only here</span>}
      </nav>
      {Layout ? <Layout key={view.id} view={view} item={at.item} />
        : <p className="p-6 text-muted-foreground">{plan.views.length ? "There is no such tab." : "No tabs yet. Add one with the `view` method, or run `setup`."}</p>}
      {editing && view && <TabEditor view={view} close={() => setEditing(false)} />}
    </main>
  );
}

function TabEditor({ view, close }: { view: View; close(): void }) {
  const { plan, run, busy } = usePlan();
  const [title, setTitle] = useState(view.title);
  const [text, setText] = useState(view.text);
  const [seen] = useState(view.changedAt); // moving the tab doesn't change it
  const i = plan.views.findIndex((v) => v.id === view.id);
  // A tab moves right by putting the one after it before this one.
  const left = () => run("view", { id: view.id, before: plan.views[i - 1].id });
  const right = () => run("view", { id: plan.views[i + 1].id, before: view.id });
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit tab</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-2"><Label htmlFor="tab-title">Name</Label><Input id="tab-title" value={title} maxLength={40} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="flex flex-col gap-2"><Label htmlFor="tab-text">Text at the top</Label><Textarea id="tab-text" value={text} onChange={(e) => setText(e.target.value)} /></div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !title.trim()} onClick={async () => { if (await run("view", { id: view.id, title: title.trim(), text, seen })) close(); }}>Save</Button>
          <Button variant="outline" disabled={busy || i < 1} onClick={left}>Move left</Button>
          <Button variant="outline" disabled={busy || i > plan.views.length - 2} onClick={right}>Move right</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
