/**
 * @aaddrick/muscriptor: a recording as MIDI, by MuScriptor (Kyutai and Mirelo), on this machine.
 *
 * - `transcribe` takes a file or another behavior's stored file and writes `notes-<name>` (all the model heard),
 *   `midi-<name>` (a named track per instrument, without the shortest, false notes) and `transcription-<name>` (from
 *   which audio, with which version, weights and settings). The same audio with the same settings isn't heard again;
 *   another `minNoteMs` only makes the MIDI again.
 * - `install` makes the Python environment and downloads the weights. `transcribe` makes a missing environment too,
 *   so a new `version` needs nothing else; it never downloads weights, and the model runs offline.
 * - `prune` deletes environments, and if asked weights, that the settings don't use. `keepPrevious` has
 *   `transcribe` do that for environments and for other revisions of the same weights.
 * - `forget` deletes transcriptions.
 *
 * Every setting is a global argument, and most can be given to `transcribe` for one run.
 */
import { z } from "npm:zod@4";
import { environment, others, pythonOf, type Wanted } from "./_lib/environment.ts";
import { type Heard, HeardSchema, toMidi } from "./_lib/midi.ts";
import { type RunTool, runTool } from "./_lib/process.ts";
import { SCRIPT } from "./_lib/script.ts";

/** The settings that can also be given for one run. */
const settings = {
  version: z.string().regex(/^\d+(\.\d+)+([a-z]+\d+)?$/, "an exact version, such as 0.4.0").describe(
    "MuScriptor's version on PyPI, exact",
  ),
  packagesBefore: z.string().datetime().describe(
    "Its dependencies are the newest from before this moment, so the same settings always make the same environment. Move it along with version",
  ),
  model: z.enum(["small", "medium", "large"]).describe("Which weights"),
  weightsRevision: z.string().regex(/^[0-9a-f]{40}$/).nullable().describe(
    "Commit of the weights on Hugging Face; null is the one downloaded last",
  ),
  device: z.enum(["auto", "cuda", "mps", "cpu"]),
  instruments: z.array(z.string().min(1)).describe(
    "Only these can be heard, such as voice or electric_bass; empty is all",
  ),
  beamSize: z.number().int().min(1),
  cfgCoef: z.number().describe("How strongly the model is held to the audio and instruments; 1 is off"),
  temperature: z.number().positive().nullable().describe(
    "Sample at this temperature; null takes the likeliest, the same every time",
  ),
  batchSize: z.number().int().min(1).describe(
    "Pieces of 5 s heard at once; over 1 is faster but breaks notes where pieces meet",
  ),
  minNoteMs: z.number().min(0).describe("Shorter notes are false ones and are left out of the MIDI"),
  keepPrevious: z.enum(["on", "safe", "off"]).describe(
    "What happens to another version's environment, and to other revisions of the same weights. on: they stay. safe: deleted after a successful transcription. off: the environments are deleted before the new one is made, the weights as with safe",
  ),
};

export const GlobalArgs = z.object({
  ...settings,
  version: settings.version.default("0.4.0"),
  packagesBefore: settings.packagesBefore.default("2026-12-20T05:51:14Z"),
  model: settings.model.default("medium"),
  weightsRevision: settings.weightsRevision.default(null),
  device: settings.device.default("auto"),
  instruments: settings.instruments.default([]),
  beamSize: settings.beamSize.default(1),
  cfgCoef: settings.cfgCoef.default(1),
  temperature: settings.temperature.default(null),
  batchSize: settings.batchSize.default(1),
  minNoteMs: settings.minNoteMs.default(60),
  keepPrevious: settings.keepPrevious.default("on"),
  limitMinutes: z.number().positive().default(20).describe("The model is stopped after this long"),
  setupMinutes: z.number().positive().default(30).describe(
    "How long making the environment, or downloading weights, may take",
  ),
  environments: z.string().min(1).default("~/.cache/swamp-muscriptor").describe(
    "Folder for the environments, about 6 GB each. Behaviors that delete old versions and use different ones need one each",
  ),
  uv: z.string().min(1).default("uv"),
});
export type GlobalArgs = z.infer<typeof GlobalArgs>;

const Name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
export const TranscribeArgs = z.object({
  name: Name.describe("What to call the result"),
  path: z.string().startsWith("/").optional().describe("The audio, a file on this machine: WAV, FLAC, MP3 or OGG"),
  data: z.object({ behavior: z.string().min(1), name: z.string().min(1) }).optional().describe(
    "Or a file another behavior stored",
  ),
  again: z.boolean().default(false).describe("Listen again though the audio and the settings are the same"),
  ...z.object(settings).partial().shape,
}).refine((a) => !a.path !== !a.data, "give either path or data");
type TranscribeArgs = z.infer<typeof TranscribeArgs>;

/** What decides what is heard. The device is not in it: it only decides how fast. */
const UsedSchema = z.object({
  version: settings.version,
  packagesBefore: settings.packagesBefore,
  model: settings.model,
  weightsRevision: z.string(),
  instruments: settings.instruments,
  beamSize: settings.beamSize,
  cfgCoef: settings.cfgCoef,
  temperature: settings.temperature,
  batchSize: settings.batchSize,
});
const NotesSchema = HeardSchema.extend({ audioSha256: z.string(), used: UsedSchema });

export const TranscriptionSchema = z.object({
  name: z.string(),
  audio: z.string().describe("where it was read from"),
  audioSha256: z.string(),
  used: UsedSchema,
  transcribedAt: z.string(),
  minNoteMs: z.number(),
  midiSha256: z.string(),
  heard: z.number().int().describe("notes the model gave, without drums"),
  dropped: z.number().int().describe("of those, shorter than minNoteMs"),
  drums: z.number().int(),
  instruments: z.array(z.object({ name: z.string(), notes: z.number().int(), dropped: z.number().int() })),
  device: z.string(),
  loadSec: z.number(),
  transcribeSec: z.number(),
  peakGpuMb: z.number().nullable(),
});
export type Transcription = z.infer<typeof TranscriptionSchema>;

const WeightsSchema = z.object({ model: z.string(), revision: z.string(), bytes: z.number(), main: z.boolean() });
type Weights = z.infer<typeof WeightsSchema>;
const InstalledSchema = z.object({
  version: z.string(),
  packagesBefore: z.string(),
  environment: z.string(),
  model: z.string(),
  weightsRevision: z.string(),
  installedAt: z.string(),
});
const PrunedSchema = z.object({
  prunedAt: z.string(),
  dryRun: z.boolean().describe("true: nothing was deleted"),
  environments: z.array(z.string()),
  weights: z.array(WeightsSchema),
});

type Handle = { name: string };
type Record_ = {
  name: string;
  specName?: string;
  attributes: Record<string, unknown>;
  modelType: string;
  modelId: string;
};
/** The parts of swamp's method context used here. */
export type Ctx = {
  globalArgs: GlobalArgs;
  signal: AbortSignal;
  definition: { name: string };
  modelType: unknown;
  modelId: string;
  logger: { info(msg: string): void };
  readResource(name: string): Promise<unknown>;
  readModelData(behavior: string, spec?: string): Promise<Record_[]>;
  writeResource(spec: string, name: string, data: Record<string, unknown>): Promise<Handle>;
  createFileWriter(
    spec: string,
    name: string,
    opt?: { contentType?: string },
  ): { writeAll(bytes: Uint8Array): Promise<Handle> };
  dataRepository: {
    getContent(type: unknown, id: string, name: string): Promise<Uint8Array | null>;
    delete(type: unknown, id: string, name: string): Promise<void>;
  };
};

const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource))].map((b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The methods, with `run` in place of real processes for tests. */
export function methods(run: RunTool = runTool) {
  const rootOf = (ctx: Ctx) =>
    ctx.globalArgs.environments.replace(/^~(?=\/|$)/, () => {
      const home = Deno.env.get("HOME");
      if (!home) throw new Error("HOME isn't set: give environments as a whole path");
      return home;
    });
  const ready = (ctx: Ctx, wanted: Wanted) => {
    const { uv, setupMinutes } = ctx.globalArgs;
    return environment(
      rootOf(ctx),
      wanted,
      { uv, setupMinutes, signal: ctx.signal, run },
      () => ctx.logger.info(`making the environment of MuScriptor ${wanted.version}: several GB, only the first time`),
    );
  };

  /** Have the script do one thing, in `folder`'s Python. */
  async function ask(
    ctx: Ctx,
    folder: string,
    what: string,
    given: Record<string, unknown>,
    minutes: number,
  ): Promise<unknown> {
    const dir = await Deno.makeTempDir({ prefix: "muscriptor-" });
    try {
      const r = await run(pythonOf(folder), ["-I", "-", what, JSON.stringify(given), `${dir}/answer.json`], {
        signal: ctx.signal,
        timeoutMs: minutes * 60_000,
        input: SCRIPT,
      });
      if (r.timedOut) throw new Error(`MuScriptor was stopped after ${minutes} minutes without finishing (${what})`);
      if (!r.success) {
        throw new Error(`MuScriptor failed (${what}): ${r.stderr.trim().slice(-800) || "it gave no reason"}`);
      }
      return JSON.parse(await Deno.readTextFile(`${dir}/answer.json`));
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  }

  /** Delete the other environments and the weights `unused` picks, or only say which. */
  async function clear(
    ctx: Ctx,
    wanted: Wanted,
    folder: string,
    opt: { dryRun: boolean; unfinished: boolean; unused?: (w: Weights[]) => Weights[] },
  ) {
    const root = rootOf(ctx), environments = await others(root, wanted, opt.unfinished);
    const weights = opt.unused
      ? opt.unused(z.array(WeightsSchema).parse(await ask(ctx, folder, "weights", {}, 5)))
      : [];
    if (!opt.dryRun) {
      if (weights.length) await ask(ctx, folder, "delete", { revisions: weights.map((w) => w.revision) }, 5);
      for (const e of environments) await Deno.remove(`${root}/${e}`, { recursive: true });
    }
    const names = [...environments, ...weights.map((w) => `the ${w.model} weights ${w.revision.slice(0, 8)}`)];
    ctx.logger.info(`${opt.dryRun ? "would delete" : "deleted"} ${names.join(", ") || "nothing"}`);
    return names.length || opt.dryRun
      ? [
        await ctx.writeResource("pruned", "pruned", {
          prunedAt: new Date().toISOString(),
          dryRun: opt.dryRun,
          environments,
          weights,
        }),
      ]
      : [];
  }

  /** The environment to use; with keepPrevious off, the others go before a missing one is made. */
  async function prepare(ctx: Ctx, g: GlobalArgs, usual: boolean): Promise<{ folder: string; handles: Handle[] }> {
    const handles = usual && g.keepPrevious === "off"
      ? await clear(ctx, g, "", { dryRun: false, unfinished: false })
      : [];
    return { folder: await ready(ctx, g), handles };
  }

  async function read(ctx: Ctx, args: TranscribeArgs): Promise<{ audio: string; bytes: Uint8Array }> {
    if (args.path) return { audio: args.path, bytes: await Deno.readFile(args.path) };
    const { behavior, name } = args.data!;
    const rec = (await ctx.readModelData(behavior)).find((r) => r.name === name);
    const bytes = rec && await ctx.dataRepository.getContent(rec.modelType, rec.modelId, rec.name);
    if (!bytes) throw new Error(`${behavior} has no file ${name}`);
    return { audio: `${behavior}:${name}`, bytes };
  }

  return {
    install: {
      description:
        "Make MuScriptor's Python environment and download the weights (needs `uvx hf auth login` once, and the licence accepted)",
      kind: "action" as const,
      arguments: z.object({}),
      execute: async (_: unknown, ctx: Ctx) => {
        const { version, packagesBefore, model, weightsRevision, setupMinutes } = ctx.globalArgs;
        const { folder, handles } = await prepare(ctx, ctx.globalArgs, true);
        const { revision } = z.object({ revision: z.string() }).parse(
          await ask(ctx, folder, "fetch", { size: model, revision: weightsRevision }, setupMinutes),
        );
        const now = {
          version,
          packagesBefore,
          environment: folder,
          model,
          weightsRevision: revision,
          installedAt: new Date().toISOString(),
        };
        ctx.logger.info(`MuScriptor ${version} is ready, with the ${model} weights ${revision.slice(0, 8)}`);
        return { dataHandles: [...handles, await ctx.writeResource("installed", "installed", now)] };
      },
    },
    transcribe: {
      description:
        "Transcribe a recording to MIDI, every instrument; does nothing if that is done with the same settings",
      kind: "action" as const,
      arguments: TranscribeArgs,
      execute: async (args: TranscribeArgs, ctx: Ctx) => {
        const given = Object.fromEntries(
          Object.keys(settings).map((k) => [k, args[k as keyof TranscribeArgs]]).filter(([, v]) => v !== undefined),
        );
        const g: GlobalArgs = { ...ctx.globalArgs, ...given };
        const { version, packagesBefore, model, device, instruments, beamSize, cfgCoef, temperature, batchSize } = g;
        const { audio, bytes: sound } = await read(ctx, args);
        const audioSha256 = await sha256(sound), handles: Handle[] = [];
        const own = async (name: string) => await ctx.dataRepository.getContent(ctx.modelType, ctx.modelId, name);

        const saved = await own(`notes-${args.name}`);
        const last = saved ? NotesSchema.parse(JSON.parse(new TextDecoder().decode(saved))) : null;
        const wanted = (revision: string) =>
          UsedSchema.parse({
            version,
            packagesBefore,
            model,
            weightsRevision: g.weightsRevision ?? revision,
            instruments,
            beamSize,
            cfgCoef,
            temperature,
            batchSize,
          });
        let notes =
          !args.again && last?.audioSha256 === audioSha256 && same(last.used, wanted(last.used.weightsRevision))
            ? last
            : null;
        // Trying another version, model or revision for one run must not cost the usual one.
        const usual = (["version", "packagesBefore", "model", "weightsRevision"] as const).every((k) =>
          g[k] === ctx.globalArgs[k]
        );
        let folder = "";
        if (!notes) {
          const made = await prepare(ctx, g, usual);
          folder = made.folder;
          handles.push(...made.handles);
          const dir = await Deno.makeTempDir({ prefix: "muscriptor-audio-" });
          let heard: Heard;
          try {
            await Deno.writeFile(`${dir}/audio`, sound);
            heard = HeardSchema.parse(
              await ask(ctx, folder, "transcribe", {
                audio: `${dir}/audio`,
                model,
                revision: g.weightsRevision,
                device,
                instruments,
                beamSize,
                cfgCoef,
                temperature,
                batchSize,
              }, g.limitMinutes),
            );
          } finally {
            await Deno.remove(dir, { recursive: true });
          }
          notes = { ...heard, audioSha256, used: wanted(heard.revision) };
          handles.push(
            await ctx.createFileWriter("notes", `notes-${args.name}`, { contentType: "application/json" })
              .writeAll(new TextEncoder().encode(JSON.stringify(notes))),
          );
        }

        const { bytes, instruments: parts } = toMidi(notes, g.minNoteMs);
        const kept = parts.reduce((s, i) => s + i.notes, 0);
        if (!kept) {
          throw new Error(
            `${args.name}: no note of ${g.minNoteMs} ms or more was heard (${notes.notes.length} shorter ones, ${notes.drums.length} drums)`,
          );
        }
        const record: Transcription = {
          name: args.name,
          audio,
          audioSha256,
          used: notes.used,
          transcribedAt: new Date().toISOString(),
          minNoteMs: g.minNoteMs,
          midiSha256: await sha256(bytes),
          heard: notes.notes.length,
          dropped: notes.notes.length - kept,
          drums: notes.drums.length,
          instruments: parts,
          device: notes.device,
          loadSec: notes.loadSec,
          transcribeSec: notes.transcribeSec,
          peakGpuMb: notes.peakGpuMb,
        };
        const before = await ctx.readResource(`transcription-${args.name}`) as Transcription | null;
        const midi = await own(`midi-${args.name}`);
        if (
          !folder && before && midi && await sha256(midi) === record.midiSha256 &&
          same({ ...before, transcribedAt: "", audio: "" }, { ...record, transcribedAt: "", audio: "" })
        ) {
          ctx.logger.info(`${args.name} is already transcribed from this audio with these settings: nothing to do`);
          return { dataHandles: [] };
        }
        handles.push(
          await ctx.createFileWriter("midi", `midi-${args.name}`, { contentType: "audio/midi" }).writeAll(bytes),
        );
        handles.push(
          await ctx.writeResource("transcription", `transcription-${args.name}`, TranscriptionSchema.parse(record)),
        );
        ctx.logger.info(
          `${args.name}: ${kept} notes in ${
            parts.filter((p) => p.notes).length
          } parts, ${record.dropped} short ones left out`,
        );

        if (folder && g.keepPrevious !== "on" && usual) {
          const unused = (all: Weights[]) =>
            all.filter((w) => w.model === model && w.revision !== notes!.used.weightsRevision);
          handles.push(...await clear(ctx, g, folder, { dryRun: false, unfinished: false, unused }));
        }
        return { dataHandles: handles };
      },
    },
    prune: {
      description:
        "Delete the environments the settings don't use, and what a broken-off set-up left; only says what would go unless dryRun is false",
      kind: "action" as const,
      arguments: z.object({
        dryRun: z.boolean().default(true),
        weights: z.boolean().default(false).describe(
          "also every MuScriptor weight but the one in use; getting one back means downloading it",
        ),
      }),
      execute: async (args: { dryRun: boolean; weights: boolean }, ctx: Ctx) => {
        const g = ctx.globalArgs, folder = args.weights ? await ready(ctx, g) : "";
        const unused = (all: Weights[]) => {
          const kept = all.find((w) =>
            w.model === g.model && (g.weightsRevision ? w.revision === g.weightsRevision : w.main)
          );
          if (!kept) {
            throw new Error(
              `the ${g.model} weights in use aren't on this machine, so none are deleted: run install first`,
            );
          }
          return all.filter((w) => w !== kept);
        };
        return {
          dataHandles: await clear(ctx, g, folder, {
            dryRun: args.dryRun,
            unfinished: true,
            ...(args.weights ? { unused } : {}),
          }),
        };
      },
    },
    forget: {
      description: "Delete transcriptions, with their notes and MIDI",
      kind: "action" as const,
      arguments: z.object({ names: z.array(Name) }),
      execute: async ({ names }: { names: string[] }, ctx: Ctx) => {
        for (const name of names) {
          // The record last: if this breaks off, it still says there is something to delete.
          for (const spec of ["notes", "midi", "transcription"]) {
            await ctx.dataRepository.delete(ctx.modelType, ctx.modelId, `${spec}-${name}`);
          }
        }
        ctx.logger.info(`forgot ${names.join(", ") || "nothing"}`);
        return { dataHandles: [] };
      },
    },
  };
}

export const behavior = {
  type: "@aaddrick/muscriptor",
  version: "2026.12.22.1",
  globalArguments: GlobalArgs,
  resources: {
    transcription: {
      description:
        "One transcription: the audio, version, weights and settings, and the notes kept and dropped (transcription-<name>)",
      schema: TranscriptionSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    installed: {
      description: "The last install",
      schema: InstalledSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    pruned: {
      description: "What was last deleted, or would be",
      schema: PrunedSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
  },
  files: {
    notes: {
      description: "All the model heard, as JSON (notes-<name>)",
      contentType: "application/json",
      lifetime: "infinite" as const,
      garbageCollection: 2,
    },
    midi: {
      description: "The transcription, a track per instrument, without the false notes (midi-<name>)",
      contentType: "audio/midi",
      lifetime: "infinite" as const,
      garbageCollection: 2,
    },
  },
  methods: methods(),
};
