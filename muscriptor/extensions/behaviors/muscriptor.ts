/**
 * @aaddrick/muscriptor: a recording as MIDI, by MuScriptor (Kyutai and Mirelo), on this machine.
 *
 * - `transcribe` takes a file or another behavior's stored file and writes `notes-<name>` (all the model heard),
 *   `midi-<name>` (a named track per instrument, without the shortest, false notes) and `transcription-<name>` (from
 *   which audio, with which version, weights and settings). The same audio with the same settings isn't heard again;
 *   another `minNoteMs` only makes the MIDI again.
 * - `install` makes the Python environment and downloads the weights. `transcribe` makes a missing environment too,
 *   and downloads missing weights, unless `autoInstall` is off; the model itself runs offline.
 * - `prune` deletes environments, and if asked weights, that the settings don't use. `keepPrevious` has
 *   `transcribe` do that for environments and for other revisions of the same weights.
 * - `forget` deletes transcriptions.
 *
 * Every setting is a global argument, and most can be given to `transcribe` for one run.
 */
import { z } from "npm:zod@4";
import { folderName, ifUnused, others, pythonOf, type Wanted, withEnvironment } from "./_lib/environment.ts";
import { type Heard, HeardSchema, toMidi } from "./_lib/midi.ts";
import { type RunTool, runTool } from "./_lib/process.ts";
import { SCRIPT } from "./_lib/script.ts";

/** Every setting, with its default. Written out in full: the registry's page is read from this text. */
export const GlobalArgs = z.object({
  version: z.string().regex(/^\d+(\.\d+)+((a|b|rc|\.post|\.dev)\d+)?$/, "an exact version, such as 0.4.0").describe(
    "MuScriptor's version on PyPI, exact",
  ).default("0.4.0"),
  packagesBefore: z.string().datetime().describe(
    "Its dependencies are the newest from before this moment, so the same settings always make the same environment. Move it along with version",
  ).default("2026-12-20T05:51:14Z"),
  model: z.enum(["small", "medium", "large"]).describe(
    "Which weights. Each has a licence of its own to accept on huggingface.co/MuScriptor",
  ).default("medium"),
  weightsRevision: z.string().regex(/^[0-9a-f]{40}$/, "a whole commit of 40 characters, or null").nullable().describe(
    "Whole commit (40 characters) of the weights on Hugging Face, for this model only; null takes what is on this machine, or else the newest",
  ).default(null),
  device: z.enum(["auto", "cuda", "mps", "cpu"]).default("auto"),
  instruments: z.array(z.string().min(1)).describe(
    "Only these can be heard, such as voice or electric_bass; empty is all",
  ).default([]),
  beamSize: z.number().int().min(1).default(1),
  cfgCoef: z.number().describe("How strongly the model is held to the audio and instruments; 1 is off").default(1),
  temperature: z.number().positive().nullable().describe(
    "Sample at this temperature; null takes the likeliest, the same every time",
  ).default(null),
  batchSize: z.number().int().min(1).describe(
    "Pieces of 5 s heard at once; over 1 is faster but breaks notes where pieces meet",
  ).default(1),
  minNoteMs: z.number().min(0).describe("Shorter notes are false ones and are left out of the MIDI").default(60),
  autoInstall: z.boolean().describe(
    "Download what is missing, the environment or the weights, when a transcription needs it. Never fetches newer weights: install does",
  ).default(true),
  keepPrevious: z.enum(["on", "safe", "off"]).describe(
    "What happens to another version's environment, and to other revisions of the same weights. on: they stay. safe: deleted after a successful transcription. off: the environments are deleted before the new one is made, the weights as with safe",
  ).default("on"),
  limitMinutes: z.number().positive().default(20).describe("The model is stopped after this long"),
  setupMinutes: z.number().positive().default(30).describe(
    "How long making the environment, or downloading weights, may take",
  ),
  environments: z.string().min(1).default("~/.cache/swamp-muscriptor").describe(
    "Folder for the environments, about 6 GB each. Behaviors that delete old versions and use different ones need one each",
  ),
  uv: z.string().min(1).default("uv"),
});
const { shape } = GlobalArgs;
/** The settings that can also be given for one run. */
const settings = {
  version: shape.version.unwrap(),
  packagesBefore: shape.packagesBefore.unwrap(),
  model: shape.model.unwrap(),
  weightsRevision: shape.weightsRevision.unwrap(),
  device: shape.device.unwrap(),
  instruments: shape.instruments.unwrap(),
  beamSize: shape.beamSize.unwrap(),
  cfgCoef: shape.cfgCoef.unwrap(),
  temperature: shape.temperature.unwrap(),
  batchSize: shape.batchSize.unwrap(),
  minNoteMs: shape.minNoteMs.unwrap(),
  autoInstall: shape.autoInstall.unwrap(),
  keepPrevious: shape.keepPrevious.unwrap(),
};
/** The settings as `ctx.globalArgs` has them. */
export type GlobalArgs = z.infer<typeof GlobalArgs>;

/** What `transcribe` takes: a name, one source of audio, and any setting for this run only. */
export const TranscribeArgs = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).describe("What to call the result"),
  path: z.string().startsWith("/").optional().describe("The audio, a file on this machine: WAV, FLAC, MP3 or OGG"),
  data: z.object({ behavior: z.string().min(1), name: z.string().min(1) }).optional().describe(
    "Or a file another behavior stored",
  ),
  again: z.boolean().default(false).describe("Listen again though the audio and the settings are the same"),
  // The settings again, because the registry lists only what is written out here. A test keeps them the same.
  version: z.string().regex(/^\d+(\.\d+)+((a|b|rc|\.post|\.dev)\d+)?$/, "an exact version, such as 0.4.0").describe(
    "MuScriptor's version on PyPI, exact",
  ).optional(),
  packagesBefore: z.string().datetime().describe(
    "Its dependencies are the newest from before this moment, so the same settings always make the same environment. Move it along with version",
  ).optional(),
  model: z.enum(["small", "medium", "large"]).describe(
    "Which weights. Each has a licence of its own to accept on huggingface.co/MuScriptor",
  ).optional(),
  weightsRevision: z.string().regex(/^[0-9a-f]{40}$/, "a whole commit of 40 characters, or null").nullable().describe(
    "Whole commit (40 characters) of the weights on Hugging Face, for this model only; null takes what is on this machine, or else the newest",
  ).optional(),
  device: z.enum(["auto", "cuda", "mps", "cpu"]).optional(),
  instruments: z.array(z.string().min(1)).describe(
    "Only these can be heard, such as voice or electric_bass; empty is all",
  ).optional(),
  beamSize: z.number().int().min(1).optional(),
  cfgCoef: z.number().describe("How strongly the model is held to the audio and instruments; 1 is off").optional(),
  temperature: z.number().positive().nullable().describe(
    "Sample at this temperature; null takes the likeliest, the same every time",
  ).optional(),
  batchSize: z.number().int().min(1).describe(
    "Pieces of 5 s heard at once; over 1 is faster but breaks notes where pieces meet",
  ).optional(),
  minNoteMs: z.number().min(0).describe("Shorter notes are false ones and are left out of the MIDI").optional(),
  autoInstall: z.boolean().describe(
    "Download what is missing, the environment or the weights, when a transcription needs it. Never fetches newer weights: install does",
  ).optional(),
  keepPrevious: z.enum(["on", "safe", "off"]).describe(
    "What happens to another version's environment, and to other revisions of the same weights. on: they stay. safe: deleted after a successful transcription. off: the environments are deleted before the new one is made, the weights as with safe",
  ).optional(),
}).refine((a) => !a.path !== !a.data, "give either path or data");
type TranscribeArgs = z.infer<typeof TranscribeArgs>;

/** What decides what is heard. The device matters a little too (it sets the precision): it is recorded beside this. */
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
/** What the script says: what it heard, or that the weights aren't there. */
const AnswerSchema = z.union([z.object({ missing: z.literal(true) }), HeardSchema]);
const NotesSchema = HeardSchema.extend({ audioSha256: z.string(), used: UsedSchema });

/** The record of one transcription, `transcription-<name>`. */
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
  cutShort: z.number().int().describe("times the model gave up on a 5 s piece, leaving its end out"),
});
/** One transcription, as `transcription-<name>` has it. */
export type Transcription = z.infer<typeof TranscriptionSchema>;

const WeightsSchema = z.object({ model: z.string(), revision: z.string(), bytes: z.number(), main: z.boolean() });
type Weights = z.infer<typeof WeightsSchema>;
const InstalledSchema = z.object({
  version: z.string(),
  packagesBefore: z.string(),
  environment: z.string(),
  packages: z.array(z.string()).describe("all of them, with versions"),
  model: z.string(),
  weightsRevision: z.string(),
  installedAt: z.string(),
});
const PrunedSchema = z.object({
  prunedAt: z.string(),
  dryRun: z.boolean().describe("true: nothing was deleted"),
  keeping: z.string(),
  inUse: z.array(z.string()).describe("environments left because someone is using or making them"),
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
  logger: Record<"info" | "warn", (msg: string, values?: Record<string, unknown>) => void>;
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
  const inEnvironment = <T>(
    ctx: Ctx,
    wanted: Wanted,
    work: (folder: string) => Promise<T>,
    more: { refuse?: string; beforeMaking?: () => Promise<void> } = {},
  ) => {
    const { uv, setupMinutes } = ctx.globalArgs;
    return withEnvironment(
      rootOf(ctx),
      wanted,
      { uv, setupMinutes, signal: ctx.signal, run, refuse: more.refuse },
      () => {
        ctx.logger.info("making the environment of MuScriptor {version}: several GB, only the first time", {
          version: wanted.version,
        });
        return more.beforeMaking?.() ?? Promise.resolve();
      },
      work,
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
      if (r.timedOut) {
        throw new Error(
          what === "fetch"
            ? `the weights weren't downloaded within ${minutes} minutes: raise setupMinutes, because the next try starts over`
            : `MuScriptor was stopped after ${minutes} minutes without finishing (${what})`,
        );
      }
      if (!r.success) {
        throw new Error(`MuScriptor failed (${what}): ${r.stderr.trim().slice(-800) || "it gave no reason"}`);
      }
      return JSON.parse(await Deno.readTextFile(`${dir}/answer.json`));
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  }

  /** Delete the other environments nobody is using, or only say which. */
  async function clear(ctx: Ctx, wanted: Wanted, opt: { dryRun: boolean; unfinished: boolean }) {
    const root = rootOf(ctx), environments: string[] = [], inUse: string[] = [];
    for (const name of await others(root, wanted, opt.unfinished)) {
      const free = await ifUnused(root, name, async () => {
        if (opt.dryRun) return;
        // Out of its name first: a deletion broken off halfway must not pass for a finished environment.
        const going = name.endsWith(".part") ? name : `${name}.${crypto.randomUUID()}.part`;
        if (going !== name) await Deno.rename(`${root}/${name}`, `${root}/${going}`);
        await Deno.remove(`${root}/${going}`, { recursive: true });
      });
      (free ? environments : inUse).push(name);
    }
    return { environments, inUse };
  }

  /** Delete the weights `unused` picks, or only say which. */
  async function clearWeights(ctx: Ctx, folder: string, dryRun: boolean, unused: (w: Weights[]) => Weights[]) {
    const weights = unused(z.array(WeightsSchema).parse(await ask(ctx, folder, "weights", {}, 5)));
    if (!dryRun && weights.length) await ask(ctx, folder, "delete", { revisions: weights.map((w) => w.revision) }, 5);
    return weights;
  }

  /** For a deletion: it is no reason to make an environment. */
  const refuse = "deleting weights needs the environment, which isn't there: run install first";

  /** Record what was deleted, if anything was. */
  async function pruned(
    ctx: Ctx,
    wanted: Wanted,
    dryRun: boolean,
    gone: { environments: string[]; inUse: string[]; weights?: Weights[] },
  ) {
    const { environments, inUse, weights = [] } = gone;
    const names = [...environments, ...weights.map((w) => `the ${w.model} weights ${w.revision.slice(0, 8)}`)];
    const busy = inUse.length ? `; left ${inUse.join(", ")}, in use` : "";
    const deleted = (names.join(", ") || "nothing") + busy, keeping = folderName(wanted);
    ctx.logger.info(dryRun ? "would delete {deleted}; keeping {keeping}" : "deleted {deleted}; keeping {keeping}", {
      deleted,
      keeping,
    });
    if (!names.length && !dryRun) return [];
    const data = {
      prunedAt: new Date().toISOString(),
      dryRun,
      keeping: folderName(wanted),
      environments,
      inUse,
      weights,
    };
    return [await ctx.writeResource("pruned", "pruned", data)];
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
        "Make MuScriptor's Python environment and download the weights; deletes nothing. First accept the licence of the model on huggingface.co/MuScriptor, and sign in here with `uvx hf auth login`",
      kind: "action" as const,
      arguments: z.object({}),
      execute: async (_: unknown, ctx: Ctx) => {
        const { version, packagesBefore, model, weightsRevision, setupMinutes } = ctx.globalArgs;
        return await inEnvironment(ctx, { version, packagesBefore }, async (folder) => {
          const { revision, packages } = z.object({ revision: z.string(), packages: z.array(z.string()) }).parse(
            await ask(ctx, folder, "fetch", { size: model, revision: weightsRevision }, setupMinutes),
          );
          ctx.logger.info("MuScriptor {version} is ready, with the {model} weights {revision}", {
            version,
            model,
            revision,
          });
          const now = {
            version,
            packagesBefore,
            environment: folder,
            packages,
            model,
            weightsRevision: revision,
            installedAt: new Date().toISOString(),
          };
          return { dataHandles: [await ctx.writeResource("installed", "installed", now)] };
        });
      },
    },
    transcribe: {
      description:
        "Transcribe a recording to MIDI, every instrument; does nothing if that is done with the same settings. All settings but the last four can be given for this run",
      kind: "action" as const,
      arguments: TranscribeArgs,
      execute: async (args: TranscribeArgs, ctx: Ctx) => {
        const given = Object.fromEntries(
          Object.keys(settings).map((k) => [k, args[k as keyof TranscribeArgs]]).filter(([, v]) => v !== undefined),
        );
        const g: GlobalArgs = { ...ctx.globalArgs, ...given };
        // The behavior's revision is of its own model: another model for one run doesn't have it.
        if (g.model !== ctx.globalArgs.model && args.weightsRevision === undefined) g.weightsRevision = null;
        const { version, packagesBefore, model, device, instruments, beamSize, cfgCoef, temperature, batchSize } = g;
        const { audio, bytes: sound } = await read(ctx, args);
        const audioSha256 = await sha256(sound), handles: Handle[] = [];
        const own = async (name: string) => await ctx.dataRepository.getContent(ctx.modelType, ctx.modelId, name);

        const saved = await own(`notes-${args.name}`);
        // Notes from a version of this package with other settings don't parse: then it is heard again.
        const last = saved ? NotesSchema.safeParse(JSON.parse(new TextDecoder().decode(saved))).data : null;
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
          !args.again && last?.audioSha256 === audioSha256 && same(last.used, wanted(last.used.weightsRevision)) &&
            (device === "auto" || device === last.device)
            ? last
            : null;
        // Trying another version, model or revision for one run must not cost the usual one.
        const usual = (["version", "packagesBefore", "model", "weightsRevision"] as const).every((k) =>
          g[k] === ctx.globalArgs[k]
        );
        const fresh = !notes;
        if (!notes) {
          ctx.logger.info("listening to {audio} with MuScriptor {version}, {model}", { audio, version, model });
          const makeRoom = async () => {
            if (g.keepPrevious !== "off" || !usual) return;
            handles.push(...await pruned(ctx, g, false, await clear(ctx, g, { dryRun: false, unfinished: false })));
          };
          const dir = await Deno.makeTempDir({ prefix: "muscriptor-audio-" });
          let heard: Heard;
          try {
            await Deno.writeFile(`${dir}/audio`, sound);
            const given = {
              audio: `${dir}/audio`,
              model,
              revision: g.weightsRevision,
              device,
              instruments,
              beamSize,
              cfgCoef,
              temperature,
              batchSize,
            };
            const off = "autoInstall is off: turn it on, or run install with these settings on the behavior";
            const refuse = g.autoInstall
              ? undefined
              : `the environment of MuScriptor ${version} isn't there and ${off}`;
            heard = await inEnvironment(ctx, g, async (folder) => {
              const listen = async () =>
                AnswerSchema.parse(await ask(ctx, folder, "transcribe", given, g.limitMinutes));
              let answer = await listen();
              if ("missing" in answer) {
                const which = `the ${model} weights${g.weightsRevision ? ` at revision ${g.weightsRevision}` : ""}`;
                if (!g.autoInstall) throw new Error(`${which} aren't on this machine and ${off}`);
                ctx.logger.info("downloading {which}, only the first time", { which });
                await ask(ctx, folder, "fetch", { size: model, revision: g.weightsRevision }, g.setupMinutes);
                answer = await listen();
              }
              if ("missing" in answer) throw new Error("the weights were downloaded but can't be found");
              return answer;
            }, { refuse, beforeMaking: makeRoom });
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
          cutShort: notes.cutShort,
        };
        const before = await ctx.readResource(`transcription-${args.name}`) as Transcription | null;
        const midi = await own(`midi-${args.name}`);
        if (
          !fresh && before && midi && await sha256(midi) === record.midiSha256 &&
          same({ ...before, transcribedAt: "", audio: "" }, { ...record, transcribedAt: "", audio: "" })
        ) {
          ctx.logger.info("{name} is already transcribed from this audio with these settings: nothing to do", {
            name: args.name,
          });
          return { dataHandles: [] };
        }
        handles.push(
          await ctx.createFileWriter("midi", `midi-${args.name}`, { contentType: "audio/midi" }).writeAll(bytes),
        );
        handles.push(
          await ctx.writeResource("transcription", `transcription-${args.name}`, TranscriptionSchema.parse(record)),
        );
        ctx.logger.info("{name}: {kept} notes in {parts} parts, {dropped} short ones left out", {
          name: args.name,
          kept,
          parts: parts.filter((p) => p.notes).length,
          dropped: record.dropped,
        });
        if (record.cutShort) {
          ctx.logger.warn("{name}: the model gave up on {cutShort} pieces of 5 s: notes are missing there", {
            name: args.name,
            cutShort: record.cutShort,
          });
        }

        if (fresh && g.keepPrevious !== "on" && usual) {
          const unused = (all: Weights[]) =>
            all.filter((w) => w.model === model && w.revision !== notes!.used.weightsRevision);
          try {
            const weights = await inEnvironment(ctx, g, (folder) => clearWeights(ctx, folder, false, unused), {
              refuse,
            });
            const gone = await clear(ctx, g, { dryRun: false, unfinished: false });
            handles.push(...await pruned(ctx, g, false, { ...gone, weights }));
          } catch (e) {
            // The transcription is good and saved. The next one tries this again.
            ctx.logger.warn("could not delete the previous version: {error}", {
              error: e instanceof Error ? e.message : String(e),
            });
          }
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
        const g = ctx.globalArgs;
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
        const weights = args.weights
          ? await inEnvironment(ctx, g, (folder) => clearWeights(ctx, folder, args.dryRun, unused), { refuse })
          : [];
        const gone = await clear(ctx, g, { dryRun: args.dryRun, unfinished: true });
        return { dataHandles: await pruned(ctx, g, args.dryRun, { ...gone, weights }) };
      },
    },
    forget: {
      description: "Delete transcriptions, with their notes and MIDI",
      kind: "action" as const,
      arguments: z.object({ names: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)) }),
      execute: async ({ names }: { names: string[] }, ctx: Ctx) => {
        for (const name of names) {
          // The notes last: they are written first, so whatever there is of a transcription, there are notes.
          for (const spec of ["transcription", "midi", "notes"]) {
            await ctx.dataRepository.delete(ctx.modelType, ctx.modelId, `${spec}-${name}`);
          }
        }
        ctx.logger.info("forgot {names}", { names: names.join(", ") || "nothing" });
        return { dataHandles: [] };
      },
    },
  };
}

// Named one by one below, because the registry's page is read from this text.
const METHODS = methods();

/** The behavior type swamp loads. */
export const behavior = {
  type: "@aaddrick/muscriptor",
  version: "2026.12.22.3",
  upgrades: [
    {
      toVersion: "2026.12.22.2",
      description: "The registry lists all arguments of transcribe; nothing else changed",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.22.3",
      description: "Adds autoInstall (default true): transcribe downloads missing weights",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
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
  methods: {
    install: METHODS.install,
    transcribe: METHODS.transcribe,
    prune: METHODS.prune,
    forget: METHODS.forget,
  },
};
