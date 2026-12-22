/**
 * MuScriptor's Python environments: one folder per version, complete in itself (about 6 GB), so that deleting a folder
 * frees all of it and touches nothing else. uv makes them.
 */
import type { RunTool } from "./process.ts";

/** Which packages: MuScriptor's version, and the date its own dependencies are picked by. */
export type Wanted = { version: string; packagesBefore: string };
export type Uv = { uv: string; setupMinutes: number; signal: AbortSignal; run: RunTool };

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

/** The folder of `wanted` under `root`, made if it isn't there. Only a finished one has the final name. */
export async function environment(root: string, wanted: Wanted, opt: Uv, onSetup: () => void): Promise<string> {
  const folder = `${root}/${folderName(wanted)}`;
  if (await exists(pythonOf(folder))) return folder;
  onSetup();
  const part = `${folder}.${crypto.randomUUID()}.part`;
  const until = Date.now() + opt.setupMinutes * 60_000;
  const uv = async (...args: string[]) => {
    // Downloads go in the folder too: the usual cache would keep a second copy, and /tmp can be too small. uv makes
    // this folder as it starts, and venv wants the environment's not to be there yet: hence its --no-cache.
    const env = { UV_CACHE_DIR: `${part}/download` };
    const r = await opt.run(opt.uv, args, { signal: opt.signal, timeoutMs: Math.max(1, until - Date.now()), env });
    if (r.timedOut) throw new Error(`MuScriptor's environment wasn't ready after ${opt.setupMinutes} minutes`);
    if (!r.success) {
      throw new Error(
        `uv could not make MuScriptor's environment: ${r.stderr.trim().slice(-800) || "it gave no reason"}`,
      );
    }
  };
  try {
    await Deno.mkdir(root, { recursive: true });
    await uv("venv", "--no-cache", "--quiet", "--no-config", "--python", PYTHON, part);
    await uv(
      "pip",
      "install",
      "--quiet",
      "--no-config",
      "--python",
      pythonOf(part),
      "--exclude-newer",
      wanted.packagesBefore,
      `muscriptor==${wanted.version}`,
    );
    await Deno.remove(`${part}/download`, { recursive: true });
    if (await exists(folder)) await Deno.remove(folder, { recursive: true }); // its Python is gone
    await Deno.rename(part, folder);
  } finally {
    if (await exists(part)) await Deno.remove(part, { recursive: true });
  }
  return folder;
}

/** The other environments under `root`; with `unfinished`, also what a killed set-up left (or one still going). */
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
