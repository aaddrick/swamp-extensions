// Without uv or the model: `run` is a stand-in that makes the folders and answers as the script does.
import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1";
import { parseMidi } from "npm:midi-file@1.2.4";
import { z } from "npm:zod@4";
import { folderName, withEnvironment } from "./_lib/environment.ts";
import { HeardSchema, toMidi } from "./_lib/midi.ts";
import { type RunTool, runTool } from "./_lib/process.ts";
import { SCRIPT } from "./_lib/script.ts";
import { type Ctx, GlobalArgs, methods, TranscribeArgs } from "./muscriptor.ts";

const REV = "a".repeat(40), OLD = "b".repeat(40);
const said = {
  revision: REV,
  device: "cuda",
  loadSec: 1,
  transcribeSec: 2,
  peakGpuMb: 3,
  cutShort: 0,
  programs: { acoustic_piano: 0, voice: 52, violin: 40 },
  notes: [[60, 0.5, 1, "voice"], [64, 1, 1.06, "voice"], [65, 1.2, 1.259, "voice"], [48, 0.5, 2, "acoustic_piano"], [
    50,
    1,
    1.001,
    "violin",
  ]],
  drums: [[36, 0.5]],
};
const weights = [
  { model: "medium", revision: REV, bytes: 1, main: true },
  { model: "medium", revision: OLD, bytes: 1, main: false },
  { model: "small", revision: "c".repeat(40), bytes: 1, main: true },
];

async function setup(
  globalArgs: Record<string, unknown> = {},
  fail: Record<string, string> = {},
  answers: { missing?: boolean; always?: boolean } = {},
) {
  const root = await Deno.makeTempDir(),
    asked: [string, Record<string, unknown>][] = [],
    uv: string[][] = [],
    warned: string[] = [],
    minutes: number[] = [];
  await Deno.writeTextFile(`${root}/a.wav`, "RIFF");
  const no = (stderr: string) => Promise.resolve({ success: false, stdout: "", stderr, timedOut: false });
  const run: RunTool = async (command, args, opt) => {
    if (command === "uv") {
      uv.push(args);
      const step = args[1] === "compile" ? "resolve" : args[0];
      if (fail[step]) return no(fail[step]);
      if (!args.includes("--no-cache")) await Deno.mkdir(opt.env!.UV_CACHE_DIR, { recursive: true });
      if (args[0] === "venv") {
        if (await Deno.stat(args.find((a) => a.endsWith(".part"))!).catch(() => null)) {
          return no("A directory already exists");
        }
        await Deno.mkdir(`${args.find((a) => a.endsWith(".part"))}/bin`, { recursive: true });
        await Deno.writeTextFile(`${args.find((a) => a.endsWith(".part"))}/bin/python`, "");
      }
    } else {
      const [, , what, given, out] = args;
      asked.push([what, JSON.parse(given)]);
      minutes.push(opt.timeoutMs / 60_000);
      if (fail[what]) return no(fail[what]);
      await Deno.stat(command); // the environment is there
      const missing = answers.missing && what === "transcribe" &&
        (answers.always || !asked.some(([w]) => w === "fetch"));
      const answer = missing
        ? { missing: true }
        : { transcribe: said, weights, delete: [], fetch: { revision: REV, packages: ["muscriptor==0.4.0"] } }[what];
      await Deno.writeTextFile(out, JSON.stringify(answer));
    }
    return { success: true, stdout: "", stderr: "", timedOut: false };
  };
  const files = new Map<string, Uint8Array>(), records = new Map<string, Record<string, unknown>>();
  const ctx: Ctx = {
    globalArgs: GlobalArgs.parse({ environments: `${root}/env`, ...globalArgs }),
    signal: new AbortController().signal,
    definition: { name: "muscriptor" },
    modelType: {},
    modelId: "me",
    logger: { info: () => {}, warn: (m, values) => warned.push(m + JSON.stringify(values)) },
    readResource: (n) => Promise.resolve(structuredClone(records.get(n)) ?? null),
    readModelData: (b) =>
      Promise.resolve(b === "recordings" ? [{ name: "file-x", attributes: {}, modelType: "t", modelId: "r" }] : []),
    writeResource: (_, name, data) => (records.set(name, data), Promise.resolve({ name })),
    createFileWriter: (_, name) => ({ writeAll: (b) => (files.set(name, b), Promise.resolve({ name })) }),
    dataRepository: {
      getContent: (_, id, name) =>
        Promise.resolve(id === "r" ? new TextEncoder().encode("RIFF") : files.get(name) ?? null),
      delete: (_, __, name) => (files.delete(name), records.delete(name), Promise.resolve()),
    },
  };
  const m = methods(run);
  return {
    root,
    ctx,
    warned,
    minutes,
    asked,
    uv,
    files,
    records,
    m,
    transcribe: async (more: Record<string, unknown> = {}) =>
      (await m.transcribe.execute(TranscribeArgs.parse({ name: "s", path: `${root}/a.wav`, ...more }), ctx)).dataHandles
        .map((h) => h.name),
    folders: async () =>
      (await Array.fromAsync(Deno.readDir(`${root}/env`))).filter((e) => e.isDirectory).map((e) => e.name).sort(),
    heardTimes: () => asked.filter(([w]) => w === "transcribe").length,
    [Symbol.asyncDispose]: () => Deno.remove(root, { recursive: true }),
  };
}

Deno.test("MIDI: a named track per instrument, short notes left out, drums on channel 10", () => {
  const { tracks } = parseMidi(toMidi(said as never, 60).bytes);
  const on = (t: typeof tracks[0]) => t.filter((e) => e.type === "noteOn").map((e) => [e.channel, e.noteNumber]);
  assertEquals(tracks.slice(1).map(on), [[[0, 48]], [[1, 60], [1, 64]], [[9, 36]]]); // 60 ms stays, 59 goes
});

Deno.test("MIDI: exactly these bytes, worked out by hand from the MIDI file spec", () => {
  const heard = {
    programs: { clean_guitar: 27 },
    notes: [[60, 0, 0.5, "clean_guitar"]] as [number, number, number, string][],
    drums: [[36, 0.3]] as [number, number][],
  };
  const text = (s: string) => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join(" ");
  const expected = [
    `${text("MThd")} 00 00 00 06 00 01 00 03 01 f4`, // format 1, three tracks, 500 ticks a beat
    `${text("MTrk")} 00 00 00 0b 00 ff 51 03 07 a1 20 00 ff 2f 00`, // 120 bpm, so a tick is a millisecond
    `${text("MTrk")} 00 00 00 20 00 ff 03 0c ${text("clean guitar")} 00 c0 1b 00 90 3c 64 83 74 80 3c 00 00 ff 2f 00`,
    `${text("MTrk")} 00 00 00 16 00 ff 03 05 ${text("drums")} 82 2c 99 24 64 64 89 24 00 00 ff 2f 00`,
  ].join(" ");
  assertEquals([...toMidi(heard, 60).bytes].map((b) => b.toString(16).padStart(2, "0")).join(" "), expected);
});

Deno.test("transcribe: makes the environment once, listens, and does nothing the second time", async () => {
  await using t = await setup();
  assertEquals(await t.transcribe(), ["notes-s", "midi-s", "transcription-s"]);
  assertEquals(await t.folders(), ["muscriptor-0.4.0_20261220055114Z"]);
  assertEquals(t.uv[2].slice(-5, -2), ["--exclude-newer", "2026-12-20T05:51:14Z", "muscriptor==0.4.0"]);
  assertEquals((t.records.get("transcription-s")!.used as { weightsRevision: string }).weightsRevision, REV);
  assertEquals(await t.transcribe(), []);
  assertEquals([t.uv.length, t.heardTimes()], [3, 1]);
  assertEquals((await t.transcribe({ again: true })).length, 3);
  assertEquals(t.heardTimes(), 2);
});

Deno.test("transcribe: settings for one run reach the model; another limit for short notes doesn't need it", async () => {
  await using t = await setup();
  await t.transcribe({ instruments: ["voice"], beamSize: 2, temperature: 0.5 });
  const { audio: _, ...given } = t.asked[0][1];
  assertEquals(given, {
    model: "medium",
    revision: null,
    device: "auto",
    instruments: ["voice"],
    beamSize: 2,
    cfgCoef: 1,
    temperature: 0.5,
    batchSize: 1,
  });
  assertEquals(await t.transcribe({ instruments: ["voice"], beamSize: 2, temperature: 0.5, minNoteMs: 0 }), [
    "midi-s",
    "transcription-s",
  ]);
  assertEquals([t.heardTimes(), t.records.get("transcription-s")!.dropped], [1, 0]);
  await t.transcribe(); // other settings: heard again
  assertEquals(t.heardTimes(), 2);
});

Deno.test("transcribe: takes a file another behavior stored, and only one source", async () => {
  await using t = await setup();
  await t.transcribe({ path: undefined, data: { behavior: "recordings", name: "file-x" } });
  assertEquals(t.records.get("transcription-s")!.audio, "recordings:file-x");
  await assertRejects(
    () => t.transcribe({ path: undefined, data: { behavior: "recordings", name: "gone" } }),
    Error,
    "has no file gone",
  );
  assert(!TranscribeArgs.safeParse({ name: "s" }).success);
  assert(!TranscribeArgs.safeParse({ name: "s", path: "/a", data: { behavior: "b", name: "n" } }).success);
});

Deno.test("a new version: the old environment stays by default", async () => {
  await using t = await setup();
  await t.transcribe();
  t.ctx.globalArgs.version = "0.5.0";
  await t.transcribe();
  assertEquals((await t.folders()).length, 2);
  assertEquals(t.heardTimes(), 2);
});

Deno.test("keepPrevious safe: the old environment and revision go, after success only, and not for a one-off", async () => {
  await using t = await setup();
  await t.transcribe();
  await Deno.mkdir(`${t.root}/env/mine`);
  Object.assign(t.ctx.globalArgs, { keepPrevious: "safe" });
  await t.transcribe({ version: "0.3.0" });
  assertEquals((await t.folders()).length, 3);
  t.ctx.globalArgs.version = "0.5.0";
  await t.transcribe();
  assertEquals(await t.folders(), ["mine", folderName({ version: "0.5.0", packagesBefore: "2026-12-20T05:51:14Z" })]);
  assertEquals(t.asked.at(-1), ["delete", { revisions: [OLD] }]); // not the small weights

  await using u = await setup({ keepPrevious: "safe" }, { transcribe: "CUDA out of memory" });
  await Deno.mkdir(`${u.root}/env/muscriptor-0.3.0_20260101000000Z`, { recursive: true });
  await assertRejects(() => u.transcribe(), Error, "CUDA out of memory");
  assertEquals((await u.folders()).length, 2);
  assertEquals(u.files.size, 0);
});

Deno.test("keepPrevious off: the old environment goes before the new one is made, the weights only after success", async () => {
  await using t = await setup({ keepPrevious: "off" }, { pip: "no network" });
  await Deno.mkdir(`${t.root}/env/muscriptor-0.3.0_20260101000000Z`, { recursive: true });
  await t.m.transcribe.execute(TranscribeArgs.parse({ name: "s", path: `${t.root}/a.wav`, version: "0.5.0" }), t.ctx)
    .catch(() => {});
  assertEquals((await t.folders()).length, 1); // a one-off deletes nothing
  await assertRejects(() => t.transcribe(), Error, "no network");
  assertEquals([await t.folders(), t.asked], [[], []]);

  await using u = await setup({ keepPrevious: "off" });
  await u.transcribe();
  assertEquals(u.asked.map(([w]) => w), ["transcribe", "weights", "delete"]);

  // A version that can't be had, such as with packagesBefore forgotten, costs nothing.
  await using v = await setup({ keepPrevious: "off" }, { resolve: "no version of muscriptor==0.4.0" });
  await Deno.mkdir(`${v.root}/env/muscriptor-0.3.0_20260101000000Z`, { recursive: true });
  await assertRejects(() => v.transcribe(), Error, "later than the release of 0.4.0?");
  assertEquals((await v.folders()).length, 1);
});

Deno.test("an environment someone is using is not deleted, by prune or a new version", async () => {
  await using t = await setup({ keepPrevious: "safe" });
  const old = { version: "0.3.0", packagesBefore: "2026-01-01T00:00:00Z" }, name = folderName(old);
  await Deno.mkdir(`${t.root}/env/${name}/bin`, { recursive: true });
  await Deno.writeTextFile(`${t.root}/env/${name}/bin/python`, "");
  const opt = { uv: "uv", setupMinutes: 1, signal: t.ctx.signal, run: () => Promise.reject(new Error("not needed")) };
  await withEnvironment(`${t.root}/env`, old, opt, () => Promise.resolve(), async () => {
    await t.transcribe();
    await t.m.prune.execute({ dryRun: false, weights: false }, t.ctx);
    assertEquals((await t.folders()).length, 2);
  });
  await t.m.prune.execute({ dryRun: false, weights: false }, t.ctx);
  assertEquals((await t.folders()).length, 1);

  // A set-up still going has the same lock as the environment it makes; two may use one environment at once.
  const part = `${name}.0a-1.part`;
  await Deno.mkdir(`${t.root}/env/${part}`);
  await Deno.mkdir(`${t.root}/env/${name}/bin`, { recursive: true });
  await Deno.writeTextFile(`${t.root}/env/${name}/bin/python`, "");
  const use = (work: () => Promise<void>) => withEnvironment(`${t.root}/env`, old, opt, () => Promise.resolve(), work);
  await use(() =>
    use(async () => {
      await t.m.prune.execute({ dryRun: false, weights: false }, t.ctx);
      assertEquals((await t.folders()).length, 3);
    })
  );
  await t.transcribe({ again: true }); // safe leaves what a set-up left to prune
  assertEquals((await t.folders()).includes(part), true);
});

Deno.test("install deletes nothing, whatever keepPrevious says", async () => {
  await using t = await setup({ keepPrevious: "off" });
  await Deno.mkdir(`${t.root}/env/muscriptor-0.3.0_20260101000000Z`, { recursive: true });
  await t.m.install.execute({}, t.ctx);
  assertEquals((await t.folders()).length, 2);
  assert(!t.asked.some(([w]) => w === "delete"));
});

Deno.test("a deletion that breaks off doesn't leave something that looks like an environment", async () => {
  await using t = await setup();
  const name = "muscriptor-0.3.0_20260101000000Z", stuck = `${t.root}/env/${name}/stuck`;
  await Deno.mkdir(stuck, { recursive: true });
  await Deno.writeTextFile(`${stuck}/file`, "");
  await Deno.chmod(stuck, 0o500); // can't be emptied
  await assertRejects(() => t.m.prune.execute({ dryRun: false, weights: false }, t.ctx));
  const [left] = await t.folders();
  assert(left.startsWith(name) && left.endsWith(".part"), left);
  await Deno.chmod(`${t.root}/env/${left}/stuck`, 0o700);
  await t.m.prune.execute({ dryRun: false, weights: false }, t.ctx);
  assertEquals(await t.folders(), []);
});

Deno.test("a clean-up makes no environment, though its own was deleted meanwhile", async () => {
  await using t = await setup({ keepPrevious: "safe" });
  const write = t.ctx.writeResource;
  t.ctx.writeResource = async (...a) => {
    for (const f of await t.folders()) await Deno.remove(`${t.root}/env/${f}`, { recursive: true });
    return await write(...a);
  };
  assertEquals((await t.transcribe()).length, 3);
  assertEquals([t.uv.filter((a) => a[0] === "venv").length, await t.folders()], [1, []]);
  assertStringIncludes(t.warned.join(), "could not delete the previous version");
});

const FAKES: Record<string, string> = {
  "torch.py": "class cuda:\n    max_memory_reserved = staticmethod(lambda: 3 * 2**20)\n",
  "huggingface_hub/__init__.py": `import os
from . import constants
def hf_hub_download(repo, name, revision=None, local_files_only=False):
    assert os.environ["HF_HUB_OFFLINE"] == "1" and local_files_only
    if "large" in repo:
        from .errors import LocalEntryNotFoundError
        raise LocalEntryNotFoundError()
    return "/cache/snapshots/%s/%s" % (revision or "main-revision", name)
`,
  "huggingface_hub/constants.py": "import os\nHF_HUB_CACHE = os.environ['HF_HUB_CACHE']\n",
  "huggingface_hub/errors.py": "class LocalEntryNotFoundError(Exception): pass\n",
  "muscriptor.py": `import json, sys, types, warnings
class NoteStartEvent:
    def __init__(self, index, pitch, start_time, instrument): self.__dict__.update(locals())
class NoteEndEvent:
    def __init__(self, start_event_index, end_time): self.__dict__.update(locals())
class TranscriptionModel:
    @classmethod
    def load_model(cls, path, device=None):
        self = cls()
        self._device = types.SimpleNamespace(type=device or "cuda")
        return self
    def _program_for_instrument(self, name): return {"voice": 52, "violin": 40}[name]
    def transcribe(self, audio, **given):
        print(json.dumps(given))
        yield NoteStartEvent(1, 64, 1.0, "voice")
        yield NoteStartEvent(2, 36, 0.5, "drums")
        yield NoteEndEvent(2, 0.51)
        warnings.warn("chunk 0 (seek=0.0s) did not emit EOS within 2000 tokens", RuntimeWarning)
        warnings.warn("something else")
        if audio != "endless": yield NoteEndEvent(1, 2.00001)
`,
};

Deno.test("(real processes) the Python script, with stand-ins for its packages", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/huggingface_hub`);
    for (const [name, text] of Object.entries(FAKES)) await Deno.writeTextFile(`${dir}/${name}`, text);
    const ask = (more: Record<string, unknown>) => {
      const given = {
        ...{
          audio: "a",
          model: "medium",
          revision: REV,
          device: "auto",
          instruments: ["voice"],
          beamSize: 2,
          cfgCoef: 1,
        },
        ...{ temperature: null, batchSize: 1, ...more },
      };
      return runTool("python3", ["-I", "-", "transcribe", JSON.stringify(given), `${dir}/out.json`], {
        signal: new AbortController().signal,
        timeoutMs: 20_000,
        env: { HF_HUB_CACHE: `${dir}/cache` },
        input: `import sys\nsys.path.insert(0, ${JSON.stringify(dir)})\n${SCRIPT}`,
      });
    };
    const r = await ask({});
    assert(r.success, r.stderr);
    const { loadSec: _, transcribeSec: __, ...heard } = HeardSchema.parse(
      JSON.parse(await Deno.readTextFile(`${dir}/out.json`)),
    );
    assertEquals(heard, {
      ...{ revision: REV, device: "cuda", cutShort: 1, peakGpuMb: 3, programs: { voice: 52 } },
      ...{ notes: [[64, 1, 2, "voice"]], drums: [[36, 0.5]] },
    });
    assertEquals(JSON.parse(r.stdout), {
      ...{ instruments: ["voice"], beam_size: 2, cfg_coef: 1, batch_size: 1 },
      ...{ prelude_forcing: true, use_sampling: false, temperature: 1 },
    });
    assertStringIncludes((await ask({ audio: "endless" })).stderr, "1 notes never ended");
    await ask({ model: "large" });
    const answer = async () => JSON.parse(await Deno.readTextFile(`${dir}/out.json`));
    assertEquals(await answer(), { missing: true });
    // main has no weights, as after a broken download: the ones downloaded last are used, unless a revision is asked for.
    for (const [rev, day] of [[OLD, 1], [REV, 2]] as const) {
      const snapshot = `${dir}/cache/models--MuScriptor--muscriptor-large/snapshots/${rev}`;
      await Deno.mkdir(snapshot, { recursive: true });
      await Deno.writeTextFile(`${snapshot}/model.safetensors`, "");
      await Deno.utime(`${snapshot}/model.safetensors`, day, day);
    }
    assert((await ask({ model: "large", revision: null })).success);
    assertEquals((await answer()).revision, REV);
    await ask({ model: "large" });
    assertEquals(await answer(), { missing: true });
    const sampled = JSON.parse((await ask({ temperature: 0.5, batchSize: 4 })).stdout);
    assertEquals([sampled.prelude_forcing, sampled.use_sampling, sampled.temperature], [false, true, 0.5]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("(real processes) the Python script says what is wrong with a model and revision", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/huggingface_hub`);
    await Deno.mkdir(`${dir}/snap/${OLD}`, { recursive: true });
    await Deno.mkdir(`${dir}/snap/${REV}`);
    await Deno.writeTextFile(`${dir}/snap/${REV}/model.safetensors`, "");
    await Deno.writeTextFile(
      `${dir}/huggingface_hub/errors.py`,
      `class HfHubHTTPError(Exception):
    def __init__(self, code):
        self.response = type("R", (), {"status_code": code})
class RepositoryNotFoundError(HfHubHTTPError): pass
class GatedRepoError(RepositoryNotFoundError): pass
class RevisionNotFoundError(HfHubHTTPError): pass
class LocalEntryNotFoundError(FileNotFoundError): pass
class CacheNotFound(Exception): pass
`,
    );
    await Deno.writeTextFile(
      `${dir}/huggingface_hub/__init__.py`,
      `import os, types
from .errors import *
def snapshot_download(repo, revision=None, allow_patterns=None):
    assert "HF_HUB_OFFLINE" not in os.environ
    if "large" in repo: raise GatedRepoError(403)
    if revision == "offline": raise LocalEntryNotFoundError()
    if revision in ("broken", "token"):  # as the library does: the answer is behind 'not found locally'
        try: raise HfHubHTTPError(500 if revision == "broken" else 403)
        except HfHubHTTPError as e: raise LocalEntryNotFoundError() from e
    if revision in ("nobody", "of-small"): raise RevisionNotFoundError(404)
    return ${JSON.stringify(dir)} + "/snap/" + (revision or "${REV}")
def scan_cache_dir():
    def rev(name, file): return types.SimpleNamespace(
        commit_hash=name, size_on_disk=1, refs=["main"], files=[types.SimpleNamespace(file_name=file)])
    revs = [rev("of-small", "model.safetensors"), rev("half", "config.json")]
    return types.SimpleNamespace(repos=[types.SimpleNamespace(repo_id="MuScriptor/muscriptor-small", revisions=revs)])
`,
    );
    const fetch = (size: string, revision: string | null) => script("fetch", { size, revision });
    const script = (what: string, given: Record<string, unknown>) =>
      runTool("python3", ["-I", "-", what, JSON.stringify(given), `${dir}/out.json`], {
        signal: new AbortController().signal,
        timeoutMs: 20_000,
        input: `import sys\nsys.path.insert(0, ${JSON.stringify(dir)})\n${SCRIPT}`,
      });
    for (
      const [size, revision, why] of [
        ["medium", "of-small", "not one of the medium weights: it belongs to small. Each size"],
        ["medium", "nobody", "not one of the medium weights. Each size"],
        ["medium", OLD, "has no model.safetensors in it"],
        ["medium", "offline", "Hugging Face can't be reached"],
        ["large", null, "accept: do that at https://huggingface.co/MuScriptor/muscriptor-large"],
        ["medium", "broken", "Hugging Face answered with error 500"],
        ["medium", "token", "permission to read public gated repositories"],
      ] as const
    ) {
      const r = await fetch(size, revision);
      assert(!r.success);
      assertStringIncludes(r.stderr, why);
    }
    assert((await fetch("medium", null)).success);
    assertEquals(JSON.parse(await Deno.readTextFile(`${dir}/out.json`)).revision, REV);
    // A revision whose download broke off isn't weights, or prune would keep it and delete the good ones.
    assert((await script("weights", {})).success);
    const listed = JSON.parse(await Deno.readTextFile(`${dir}/out.json`));
    assertEquals(listed.map((w: { revision: string }) => w.revision), ["of-small"]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("missing weights are downloaded once, and then it listens", async () => {
  await using t = await setup({ weightsRevision: OLD }, {}, { missing: true });
  assertEquals((await t.transcribe()).length, 3);
  assertEquals(t.asked.map(([w]) => w), ["transcribe", "fetch", "transcribe"]);
  assertEquals(t.asked[1][1], { size: "medium", revision: OLD });

  await using u = await setup({ weightsRevision: OLD, setupMinutes: 7 }, {}, { missing: true });
  await u.transcribe({ model: "large", autoInstall: true });
  assertEquals(u.asked[1], ["fetch", { size: "large", revision: null }]);
  assertEquals(u.minutes[1], 7);
});

Deno.test("a bad model and revision stop with the script's reason, and store nothing", async () => {
  await using t = await setup({ weightsRevision: OLD }, { fetch: "it belongs to small" }, { missing: true });
  await assertRejects(() => t.transcribe(), Error, "it belongs to small");
  assertEquals([t.files.size, t.records.size], [0, 0]);
});

Deno.test("another model or revision for one run deletes no weights; prune keeps a pinned revision", async () => {
  await using t = await setup({ keepPrevious: "safe" });
  await t.transcribe({ model: "large" });
  await t.transcribe({ weightsRevision: REV });
  await t.transcribe({ version: "0.3.0" });
  assert(!t.asked.some(([w]) => w === "delete" || w === "weights"));
  await using u = await setup({ weightsRevision: OLD });
  await u.transcribe();
  await u.m.prune.execute({ dryRun: false, weights: true }, u.ctx);
  assertEquals(u.asked.at(-1), ["delete", { revisions: [REV, "c".repeat(40)] }]);
});

Deno.test("weights that never arrive, or a run's own autoInstall off, stop it", async () => {
  await using t = await setup({}, {}, { missing: true, always: true });
  await assertRejects(() => t.transcribe(), Error, "can't be found");
  await assertRejects(() => t.transcribe({ autoInstall: false }), Error, "autoInstall is off");
  await assertRejects(
    () => t.transcribe({ version: "0.3.0", autoInstall: false }),
    Error,
    "environment of MuScriptor 0.3.0",
  );
});

Deno.test("another model for one run leaves the behavior's revision out, unless one is given", async () => {
  await using t = await setup({ weightsRevision: OLD });
  const asked = async (more: Record<string, unknown>) => {
    await t.transcribe({ again: true, ...more });
    return t.asked.at(-1)![1].revision;
  };
  assertEquals(await asked({}), OLD);
  assertEquals(await asked({ model: "medium" }), OLD);
  assertEquals(await asked({ model: "large" }), null);
  assertEquals(await asked({ model: "large", weightsRevision: REV }), REV);
});

Deno.test("autoInstall off: nothing is downloaded, and it says to run install", async () => {
  await using t = await setup({ autoInstall: false }, {}, { missing: true });
  await assertRejects(
    () => t.transcribe(),
    Error,
    "environment of MuScriptor 0.4.0 isn't there and autoInstall is off",
  );
  assertEquals(t.uv, []);
  const python = `${t.root}/env/${folderName({ version: "0.4.0", packagesBefore: "2026-12-20T05:51:14Z" })}/bin`;
  await Deno.mkdir(python, { recursive: true });
  await Deno.writeTextFile(`${python}/python`, "");
  await assertRejects(() => t.transcribe(), Error, "the medium weights aren't on this machine and autoInstall is off");
  assertEquals(t.asked.map(([w]) => w), ["transcribe"]);
});

Deno.test("many set-ups of one version at once: the first environment stays, whoever finishes later", async () => {
  for (let round = 0; round < 25; round++) {
    await using t = await setup();
    const wanted = { version: "0.4.0", packagesBefore: "2026-12-20T05:51:14Z" };
    const python = `${t.root}/env/${folderName(wanted)}/bin/python`, seen = new Set<number | null>();
    // What each finds when its set-up is done has to be the same file, and still there.
    const run: RunTool = async (command, args, opt) => {
      if (args[0] === "venv") {
        const part = args.find((a) => a.endsWith(".part"))!;
        await Deno.mkdir(`${part}/bin`, { recursive: true });
        await Deno.writeTextFile(`${part}/bin/python`, "");
      } else if (args[0] === "pip" && args[1] === "install") await Deno.mkdir(opt.env!.UV_CACHE_DIR);
      return { success: command === "uv", stdout: "", stderr: "", timedOut: false };
    };
    const opt = { uv: "uv", setupMinutes: 1, signal: t.ctx.signal, run };
    await Promise.all(
      Array.from(
        { length: 6 },
        () =>
          withEnvironment(`${t.root}/env`, wanted, opt, () => Promise.resolve(), async () => {
            seen.add((await Deno.stat(python)).ino);
          }),
      ),
    );
    seen.add((await Deno.stat(python)).ino);
    assertEquals([seen.size, (await t.folders()).length], [1, 1]);
  }
});

Deno.test("a clean-up that fails is a warning: the transcription stands", async () => {
  await using t = await setup({ keepPrevious: "safe" }, { weights: "cache is broken" });
  assertEquals(await t.transcribe(), ["notes-s", "midi-s", "transcription-s"]);
  assertStringIncludes(t.warned.join(), "cache is broken");
});

Deno.test("stored notes this version can't read are heard again", async () => {
  await using t = await setup();
  await t.transcribe();
  t.files.set("notes-s", new TextEncoder().encode('{"notes": [], "used": {}}'));
  assertEquals((await t.transcribe()).length, 3);
});

Deno.test("prune: only says what would go, then deletes it; weights when asked", async () => {
  await using t = await setup();
  await t.transcribe();
  for (const d of ["muscriptor-0.3.0_20260101000000Z", "muscriptor-0.4.0_20261220055114Z.0a-1.part", "other"]) {
    await Deno.mkdir(`${t.root}/env/${d}`);
  }
  await t.m.prune.execute({ dryRun: true, weights: true }, t.ctx);
  assertEquals((await t.folders()).length, 4);
  assertEquals((t.records.get("pruned")!.weights as unknown[]).length, 2);
  await t.m.prune.execute({ dryRun: false, weights: false }, t.ctx);
  assertEquals(await t.folders(), ["muscriptor-0.4.0_20261220055114Z", "other"]);
  assert(!t.asked.some(([w]) => w === "delete"));
  await using n = await setup(); // a dry run makes no environment
  await assertRejects(() => n.m.prune.execute({ dryRun: true, weights: true }, n.ctx), Error, "run install first");
  assertEquals(await n.folders(), []);
  t.ctx.globalArgs.model = "large"; // not downloaded: the ones there may be all there is
  await assertRejects(() => t.m.prune.execute({ dryRun: false, weights: true }, t.ctx), Error, "none are deleted");
});

Deno.test("a set-up that fails leaves nothing", async () => {
  await using t = await setup({}, { pip: "no network" });
  await assertRejects(() => t.transcribe(), Error, "could not make MuScriptor's environment: no network");
  assertEquals(await t.folders(), []);
});

Deno.test("forget: notes, MIDI and record go; a name that isn't there is fine", async () => {
  await using t = await setup();
  await t.transcribe();
  await t.m.forget.execute({ names: ["s", "gone"] }, t.ctx);
  assertEquals([t.files.size, t.records.size], [0, 0]);
});

Deno.test("transcribe takes the settings exactly as the behavior has them", () => {
  const all = Object.keys(GlobalArgs.shape), one = TranscribeArgs.shape as unknown as Record<string, z.ZodOptional>;
  const settings = Object.keys(one).filter((k) => !["name", "path", "data", "again"].includes(k));
  assertEquals(settings, all.slice(0, -4)); // all but the last four, as the README says
  for (const k of settings) {
    const inner = (GlobalArgs.shape as unknown as Record<string, z.ZodDefault>)[k].unwrap();
    assertEquals(z.toJSONSchema(one[k].unwrap() as z.ZodType), z.toJSONSchema(inner as z.ZodType), k);
  }
});

Deno.test("a version is exact", () => {
  assert(GlobalArgs.safeParse({ version: "0.5.0.post1" }).success);
  assert(!GlobalArgs.safeParse({ version: "latest" }).success);
  assert(!GlobalArgs.safeParse({ version: "../0.4.0" }).success);
});

Deno.test("(real processes) a tool is stopped with what it started, on a timeout or a cancelled run", async () => {
  const stop = new AbortController(), pid = await Deno.makeTempFile();
  const sh = (script: string, timeoutMs: number) =>
    runTool("bash", ["-c", script], { signal: stop.signal, timeoutMs, input: "in" });
  assertEquals((await sh("cat", 5000)).stdout, "in");
  assertStringIncludes((await sh("echo bad >&2; exit 3", 5000)).stderr, "bad");
  assert((await sh(`sleep 60 & echo $! > ${pid}; wait`, 300)).timedOut);
  assert(
    !(await new Deno.Command("kill", { args: ["-0", (await Deno.readTextFile(pid)).trim()], stderr: "null" }).output())
      .success,
  );
  setTimeout(() => stop.abort(), 200);
  await assertRejects(() => sh("sleep 60", 60_000), Error, "cancelled");
  await Deno.remove(pid);
});
