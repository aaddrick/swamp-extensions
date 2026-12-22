/** Run a command-line tool so that it can't outlive the call: it and whatever it starts are stopped together. */

export type ToolResult = { success: boolean; stdout: string; stderr: string; timedOut: boolean };
export type ToolOptions = { signal: AbortSignal; timeoutMs: number; input?: string; env?: Record<string, string> };
export type RunTool = (command: string, args: string[], opt: ToolOptions) => Promise<ToolResult>;

const GRACE_MS = 5000;
/** All a tool sees of swamp's environment: where programs, caches, the GPU, a proxy and the Hugging Face sign-in are. */
const PASSED = [
  ...["PATH", "HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "HF_HOME", "HF_HUB_CACHE", "HF_TOKEN", "HF_TOKEN_PATH"],
  ...["CUDA_VISIBLE_DEVICES", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "SSL_CERT_FILE"],
];

function killGroup(pid: number, signal: Deno.Signal) {
  try {
    Deno.kill(-pid, signal); // a negative pid is the whole group
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
}

/** A timeout is returned, for the caller to word; a cancelled run throws. */
export const runTool: RunTool = async (command, args, opt) => {
  if (opt.signal.aborted) throw new Error(`${command} was not started: the run was cancelled`);
  const env: Record<string, string> = {};
  for (const name of PASSED) {
    const value = Deno.env.get(name);
    if (value) env[name] = value;
  }
  // uv and the model are programs of their own; the README says which are run and with what.
  // swamp-quality-ignore deno-command
  const child = new Deno.Command(command, {
    args,
    clearEnv: true,
    env: { ...env, ...opt.env },
    detached: true, // a process group of its own, for killGroup
    stdin: opt.input === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (opt.input !== undefined) {
    const to = child.stdin.getWriter();
    // A tool that fails early closes stdin; its exit code says the rest.
    to.write(new TextEncoder().encode(opt.input)).then(() => to.close()).catch(() => {});
    to.closed.catch(() => {});
  }
  const output = child.output();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = (ms: number) => new Promise<null>((done) => timers.push(setTimeout(() => done(null), ms)));
  let onAbort = () => {};
  const cancelled = new Promise<null>((done) => {
    onAbort = () => done(null);
    opt.signal.addEventListener("abort", onAbort);
  });
  try {
    let out = await Promise.race([output, cancelled, after(opt.timeoutMs)]);
    const stopped = out === null;
    if (stopped) {
      killGroup(child.pid, "SIGTERM");
      out = await Promise.race([output, after(GRACE_MS)]);
      killGroup(child.pid, "SIGKILL");
      out ??= await Promise.race([output, after(GRACE_MS)]);
      if (opt.signal.aborted) throw new Error(`${command} was stopped: the run was cancelled`);
    }
    const text = (b?: Uint8Array) => new TextDecoder().decode(b);
    return {
      success: !stopped && out!.success,
      stdout: text(out?.stdout),
      stderr: text(out?.stderr),
      timedOut: stopped,
    };
  } finally {
    timers.forEach(clearTimeout);
    opt.signal.removeEventListener("abort", onAbort);
  }
};
