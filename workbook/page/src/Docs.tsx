import { useEffect, useState } from "react";
import { readRepoFile } from "@swamp-club/app-sdk";
import { useRepoFile, useSwamp } from "@swamp-club/app-sdk/react";
import { Input } from "@swamp-club/ui";
import { address, fileId, filesOf, keepLines, titled, type View } from "./data.ts";
import { Editable, Go, Md, Split, usePlan } from "./shared.tsx";

/** The md files of a folder. Each is read once for its title and the search. */
export function Files({ view, item }: { view: View; item: string }) {
  const { paths } = usePlan();
  const { client } = useSwamp();
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [find, setFind] = useState("");
  const files = filesOf(view, paths), key = files.join("\n");
  useEffect(() => {
    let on = true;
    void Promise.all(files.map(async (p) => {
      try {
        const f = await readRepoFile(client, p);
        return [p, f.kind === "text" ? f.text : ""] as const;
      } catch {
        return [p, ""] as const; // the file itself shows the error when it is opened
      }
    })).then((all) => on && setTexts(Object.fromEntries(all)));
    return () => void (on = false);
  }, [client, key]);
  const wanted = find.trim().toLowerCase();
  const shown = files.filter((p) => !wanted || `${p} ${texts[p] ?? ""}`.toLowerCase().includes(wanted));
  const path = files.find((p) => fileId(p, view.folder) === item) ?? (item ? undefined : files[0]);
  const side = (
    <>
      {view.text && <div className="mb-4 text-sm"><Md>{view.text}</Md></div>}
      <Input type="search" placeholder={`Search ${view.title.toLowerCase()}`} aria-label={`Search ${view.title}`} value={find} onChange={(e) => setFind(e.target.value)} />
      <nav className="mt-3 flex flex-col" aria-label={view.title}>
        {shown.map((p) => <Go key={p} to={address(view.id, fileId(p, view.folder))} aria-current={p === path ? "page" : undefined}
          className="rounded-md px-2 py-1.5 hover:bg-muted aria-[current]:bg-muted aria-[current]:font-medium">{titled(texts[p] ?? "", p).title}</Go>)}
      </nav>
      {!shown.length && <p className="mt-4 text-muted-foreground">{files.length ? "Nothing matches." : `No md files in ${view.folder}.`}</p>}
    </>
  );
  return <Split side={side} picked={!!item} back={address(view.id)} main={path ? <File key={path} path={path} /> : <p className="text-muted-foreground">There is no document {item}.</p>} />;
}

function File({ path }: { path: string }) {
  const { file, error } = useRepoFile(path, { pollMs: 10_000 });
  if (!file) return <p className="text-muted-foreground">{error ? `${path} could not be read: ${error}` : "Loading…"}</p>;
  const { title, body } = titled(file.kind === "text" ? file.text : "", path);
  return (
    <article className="max-w-3xl">
      <p className="mb-1 text-sm text-muted-foreground">{path}</p>
      <h2 className="mb-4 text-2xl leading-tight font-semibold text-balance">{title}</h2>
      <Md>{keepLines(body)}</Md>
    </article>
  );
}

export function Text({ view }: { view: View }) {
  const { plan, run } = usePlan();
  const h = plan.handover;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6"><div className="mx-auto flex max-w-3xl flex-col gap-8">
      {view.text && <Md>{view.text}</Md>}
      {view.handover && <div>
        {h && <p className="mb-3 text-sm text-muted-foreground">Written {new Date(h.writtenAt).toLocaleString()}</p>}
        <Editable text={h?.text ?? ""} seen={h?.writtenAt ?? ""} save={(text, seen) => run("handover", { text, seen })} />
      </div>}
      {view.file && <File path={view.file} />}
    </div></div>
  );
}
