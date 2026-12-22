/** What the model heard, and the same as MIDI. */
import { z } from "npm:zod@4";
import { writeMidi } from "npm:midi-file@1.2.4";

const Pitch = z.number().int().min(0).max(127);
export const HeardSchema = z.object({
  revision: z.string().describe("of the weights"),
  device: z.string(),
  cutShort: z.number().int().describe("times the model gave up on a 5 s piece, leaving its end out"),
  loadSec: z.number(),
  transcribeSec: z.number(),
  peakGpuMb: z.number().nullable(),
  programs: z.record(z.string(), Pitch).describe("General MIDI program by instrument"),
  notes: z.array(z.tuple([Pitch, z.number().min(0), z.number(), z.string()])).describe(
    "[pitch, start s, end s, instrument]",
  ),
  drums: z.array(z.tuple([Pitch, z.number().min(0)])).describe("[pitch, start s]"),
});
export type Heard = z.infer<typeof HeardSchema>;

const DRUM_SEC = 0.1; // the model gives a drum no length

/**
 * The notes as MIDI, a named track per instrument, ticks of a millisecond.
 * The model hears no loudness, and no tempo: 120 bpm is only the clock.
 */
export function toMidi(heard: Pick<Heard, "notes" | "drums" | "programs">, minNoteMs: number) {
  type Hit = { pitch: number; start: number; end: number };
  const ms = (sec: number) => Math.round(sec * 1000);
  const parts = new Map<string, Hit[]>(), instruments = [];
  for (const name of Object.keys(heard.programs).sort()) {
    const all = heard.notes.filter((n) => n[3] === name).map(([pitch, s, e]) => ({ pitch, start: ms(s), end: ms(e) }));
    const kept = all.filter((n) => n.end - n.start >= Math.max(1, minNoteMs));
    instruments.push({ name, notes: kept.length, dropped: all.length - kept.length });
    if (kept.length) parts.set(name, kept);
  }
  const channel = new Map(
    [...parts.keys()].map((name, i) => [name, [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][i % 15]]),
  );
  if (heard.drums.length) {
    parts.set("drums", heard.drums.map(([pitch, s]) => ({ pitch, start: ms(s), end: ms(s + DRUM_SEC) })));
    channel.set("drums", 9);
  }
  const end = { deltaTime: 0, type: "endOfTrack" as const, meta: true as const };
  const tracks = [...parts].map(([name, hits]) => {
    const ch = channel.get(name)!;
    // A note struck again while it sounds stops there: MIDI can't tell the two apart.
    const last = new Map<number, Hit>(), own: Hit[] = [];
    for (const h of hits.sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
      const before = last.get(h.pitch);
      if (before?.start === h.start) {
        before.end = Math.max(before.end, h.end);
        continue;
      }
      if (before && before.end > h.start) before.end = h.start;
      last.set(h.pitch, h);
      own.push(h);
    }
    const at = own.flatMap((h) => [{ tick: h.start, on: true, h }, { tick: h.end, on: false, h }])
      .sort((a, b) => a.tick - b.tick || Number(a.on) - Number(b.on));
    let now = 0;
    return [
      { deltaTime: 0, type: "trackName" as const, meta: true as const, text: name.replaceAll("_", " ") },
      ...(ch === 9
        ? []
        : [{ deltaTime: 0, type: "programChange" as const, channel: ch, programNumber: heard.programs[name] }]),
      ...at.map(({ tick, on, h }) => {
        const deltaTime = tick - now;
        now = tick;
        return {
          deltaTime,
          type: on ? "noteOn" as const : "noteOff" as const,
          channel: ch,
          noteNumber: h.pitch,
          velocity: on ? 100 : 0,
        };
      }),
      end,
    ];
  });
  const clock = { deltaTime: 0, type: "setTempo" as const, meta: true as const, microsecondsPerBeat: 500000 };
  const bytes = new Uint8Array(writeMidi({
    header: { format: 1, numTracks: tracks.length + 1, ticksPerBeat: 500 },
    tracks: [[clock, end], ...tracks],
  }));
  return { bytes, instruments };
}
