/**
 * MuScriptor's Python environments: one folder per version, sharing nothing but Python itself (about 6 GB), so
 * that deleting a folder frees all of it. uv makes them.
 *
 * The folder they are in can be shared by behaviors and repos, which swamp's locks don't cover. So whoever uses or makes an
 * environment holds a file lock on `<name>.lock`, and one that is locked isn't deleted. A killed process loses its locks.
 */
import type { RunTool } from "./process.ts";

/** Which packages: MuScriptor's version, and the date its own dependencies are picked by. */
export type Wanted = { version: string; packagesBefore: string };
/** `refuse`: what to say instead of making an environment that is missing. */
export type Uv = { uv: string; setupMinutes: number; signal: AbortSignal; run: RunTool; refuse?: string };

const PYTHON = "3.12";
const FOLDER = /^muscriptor-[0-9][0-9A-Za-z.]*_[0-9]+Z(\.[0-9a-f-]+\.part)?$/;

export const folderName = (w: Wanted) =>
  `muscriptor-${w.version}_${new Date(w.packagesBefore).toISOString().replace(/\.\d+Z$/, "Z").replace(/[^0-9Z]/g, "")}`;
export const pythonOf = (folder: string) => `${folder}/bin/python`;

const exists = (path: string) =>
  Deno.stat(path).then(() => true, (e) => {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  });

const lockFile = (root: string, name: string) =>
  Deno.open(`${root}/${name.replace(/_([0-9]+Z).*$/, "_$1")}.lock`, { create: true, read: true, write: true });

/**
 * Do `work` with the environment of `wanted` under `root`, made first if it isn't there. `beforeMaking` runs once it is
 * known that it can be made. Only a finished environment has the final name.
 */
export async function withEnvironment<T>(
  root: string,
  wanted: Wanted,
  opt: Uv,
  beforeMaking: () => Promise<void>,
  work: (folder: string) => Promise<T>,
): Promise<T> {
  await Deno.mkdir(root, { recursive: true });
  const folder = `${root}/${folderName(wanted)}`;
  using lock = await lockFile(root, folderName(wanted));
  await lock.lock(false);
  if (!await exists(pythonOf(folder))) {
    if (opt.refuse) throw new Error(opt.refuse);
    await make(folder, wanted, opt, beforeMaking);
  }
  return await work(folder);
}

async function make(folder: string, wanted: Wanted, opt: Uv, beforeMaking: () => Promise<void>) {
  const part = `${folder}.${crypto.randomUUID()}.part`;
  const until = Date.now() + opt.setupMinutes * 60_000;
  const wants = `muscriptor==${wanted.version}`, before = ["--exclude-newer", wanted.packagesBefore];
  const uv = async (args: string[], hint = "", input?: string) => {
    // Downloads go in the folder too: the usual cache would keep a second copy, and /tmp can be too small. uv makes
    // this folder as it starts, and venv wants the environment's not to be there yet: hence its --no-cache.
    const env = { UV_CACHE_DIR: `${part}/download` };
    const r = await opt.run(opt.uv, [...args, "--quiet", "--no-config"], {
      signal: opt.signal,
      timeoutMs: Math.max(1, until - Date.now()),
      env,
      input,
    });
    if (r.timedOut) throw new Error(`MuScriptor's environment wasn't ready after ${opt.setupMinutes} minutes`);
    if (!r.success) {
      const why = r.stderr.trim().slice(-800) || "it gave no reason";
      throw new Error(`uv could not make MuScriptor's environment${hint}: ${why}`);
    }
  };
  await uv(
    ["pip", "compile", "-", "--no-cache", "--python-version", PYTHON, ...before],
    ` (is packagesBefore, ${wanted.packagesBefore}, later than the release of ${wanted.version}?)`,
    wants,
  );
  await beforeMaking();
  try {
    await uv(["venv", "--no-cache", "--python", PYTHON, part]);
    await uv(["pip", "install", "--python", pythonOf(part), ...before, wants]);
    await Deno.remove(`${part}/download`, { recursive: true });
    // One at a time from here, or two could both find nothing there. (The other lock is shared: both are using it.)
    using placing = await Deno.open(`${folder}.placing.lock`, { create: true, write: true });
    await placing.lock(true);
    if (await exists(pythonOf(folder))) return; // made by someone else meanwhile, who may be using it
    if (await exists(folder)) await Deno.remove(folder, { recursive: true }); // its Python is gone
    await Deno.rename(part, folder);
  } finally {
    if (await exists(part)) await Deno.remove(part, { recursive: true });
  }
}

/** The other environments under `root`; with `unfinished`, also what a killed set-up left. */
export async function others(root: string, wanted: Wanted, unfinished: boolean): Promise<string[]> {
  if (!await exists(root)) return [];
  const found: string[] = [];
  for await (const e of Deno.readDir(root)) {
    if (
      e.isDirectory && FOLDER.test(e.name) && e.name !== folderName(wanted) && (unfinished || !e.name.endsWith(".part"))
    ) found.push(e.name);
  }
  return found.sort();
}

/** Run `work` only if nobody uses or makes the environment `name`; whether it ran. */
export async function ifUnused(root: string, name: string, work: () => Promise<void>): Promise<boolean> {
  using lock = await lockFile(root, name);
  if (!await lock.tryLock(true)) return false;
  await work();
  return true;
}
