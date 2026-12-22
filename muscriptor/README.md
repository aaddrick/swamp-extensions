# @aaddrick/muscriptor

A recording as MIDI, on this machine, with [MuScriptor](https://github.com/muscriptor/muscriptor) by Kyutai and Mirelo:
the whole mix, a named track for each instrument.

It needs [`uv`](https://docs.astral.sh/uv/) and, to be quick, an NVIDIA GPU (`medium` uses about 2.4 GB of its memory).
Tried on Linux only. MuScriptor's code is MIT; **its weights are CC BY-NC 4.0, not for commercial use**.

## Start

The weights are free, but gated: Hugging Face only gives them to an account that has accepted their licence.

1. Make a [Hugging Face](https://huggingface.co/join) account, or sign in to yours.
2. Accept the licence on the page of **each size you want**; one doesn't cover the others:
   [medium](https://huggingface.co/MuScriptor/muscriptor-medium) (the default),
   [small](https://huggingface.co/MuScriptor/muscriptor-small),
   [large](https://huggingface.co/MuScriptor/muscriptor-large). Access is given at once.
3. Sign in on this machine with the same account (the first command below). For a service or CI, set `HF_TOKEN` to a
   read token in its environment instead; a fine-grained one needs the permission to read public gated repositories.

```bash
uvx hf auth login
swamp behavior create @aaddrick/muscriptor muscriptor
swamp behavior run muscriptor install       # optional: the environment (about 6 GB) and the weights (1.2 GB) ahead of time
swamp behavior run muscriptor transcribe --input name=my-song --input path=/music/my-song.wav
```

From another behavior:
`context.runModel({ definition: "muscriptor", method: "transcribe", arguments: { name, data: { behavior: "recordings", name: "file-my-song" } } })`.

## What it writes

| Data                   |                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `midi-<name>`          | A track per instrument, without notes shorter than `minNoteMs`. The model hears no loudness and no tempo: every note is as loud, and 120 bpm is only the clock |
| `notes-<name>`         | All the model heard, as JSON                                                                                                                                   |
| `transcription-<name>` | The audio's SHA-256, the version, weights revision and settings, and the notes kept and dropped per instrument                                                 |

The same audio with the same settings isn't heard twice (`again` does it anyway). Changing only `minNoteMs` makes the
MIDI again without the model. MuScriptor's own correction of a lag of up to 25 ms isn't used.

## Settings

On the behavior, as global arguments. All but the last four can also be given to `transcribe`, for that run only:
`--input model=large`, `--input 'instruments:json=["voice"]'`.

| Setting                                           | Default                     |                                                                                                                           |
| ------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `version`                                         | `0.4.0`                     | MuScriptor's, exact                                                                                                       |
| `packagesBefore`                                  | `2026-12-20T05:51:14Z`      | Its dependencies are the newest from before then                                                                          |
| `model`                                           | `medium`                    | `small` (0.4 GB), `medium` (1.2 GB) or `large` (5.5 GB to download)                                                       |
| `weightsRevision`                                 | `null`                      | A whole commit (40 characters) on Hugging Face, of this `model` only; `null` takes what `install` fetched last. See below |
| `device`                                          | `auto`                      | `cuda`, `mps`, `cpu`                                                                                                      |
| `instruments`                                     | all                         | Only these can be heard. A wrong name gives the list of names                                                             |
| `beamSize`, `cfgCoef`, `temperature`, `batchSize` | MuScriptor's                | `batchSize` over 1 breaks notes held from one 5 s piece to the next                                                       |
| `minNoteMs`                                       | 60                          |                                                                                                                           |
| `autoInstall`                                     | `true`                      | `transcribe` downloads a missing environment or missing weights; `false` stops instead                                    |
| `keepPrevious`                                    | `on`                        | `on`, `safe` or `off`: see below                                                                                          |
| `limitMinutes`                                    | 20                          | The model is stopped after this                                                                                           |
| `setupMinutes`                                    | 30                          |                                                                                                                           |
| `environments`                                    | `~/.cache/swamp-muscriptor` |                                                                                                                           |
| `uv`                                              | `uv`                        |                                                                                                                           |

A setting can come from an environment variable, in the behavior's YAML. Under `swamp serve` that is the service's
environment, not your shell's:

```yaml
globalArguments:
  device: '${{ has(env.MUSCRIPTOR_DEVICE) ? env.MUSCRIPTOR_DEVICE : "auto" }}'
```

### Which weights

| `model`                  | `weightsRevision`                                 |                                                                                                                                              |
| ------------------------ | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| any                      | `null`                                            | What `install` or a first run fetched last; if that is incomplete, the weights downloaded last; if there are none, the newest are downloaded |
| any                      | one of its own commits, all 40 characters         | Exactly those                                                                                                                                |
| another one, for one run | set on the behavior                               | The behavior's revision is left out: it belongs to its own model                                                                             |
| any                      | another size's commit, or none at all             | Stops, and says whose it is if that is known, and where the right ones are listed                                                            |
| any                      | a short commit, a branch or a tag, such as `main` | Refused before anything runs: the whole commit, or `null`                                                                                    |
| any                      | an early commit without weights                   | Stops and says so                                                                                                                            |

Any other `model` is refused before anything runs, with the three names. A size whose licence isn't accepted stops the
run, with the page to accept it on. When something is missing and `autoInstall` is off, the run stops and says how to
get it. None of these stores anything. A size's commits are listed, once you have its licence, at
`https://huggingface.co/MuScriptor/muscriptor-<size>/commits/main`. The record of a transcription has the revision that
was used, whatever was asked for.

## Another version

Set `version`, and `packagesBefore` to a moment after its release. The next `transcribe` makes a new environment beside
the old one; going back is setting both back. Nothing already transcribed changes until it is transcribed again.
`cutShort` goes by the text of a warning in MuScriptor ("did not emit EOS"): look whether a new version still says that.

What happens to the previous one is up to `keepPrevious`:

|        | Other environments in the folder                                                             | Other revisions of the same weights                                         |
| ------ | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `on`   | stay                                                                                         | stay                                                                        |
| `safe` | deleted after a transcription with the new one succeeds                                      | the same                                                                    |
| `off`  | deleted before the new one is made: never two at once, but nothing to go back to if it fails | as with `safe`, because they may be wanted by something else on the machine |

An environment that another behavior or repo is using is never deleted. The weights are in Hugging Face's cache, which
every program on the machine shares: with `safe` or `off`, give all behaviors that use one model the same revision.
`transcribe` with its own `version`, `packagesBefore`, `model` or `weightsRevision` deletes nothing, and neither does
`install`. Whether the version can be had is looked up before anything is deleted. If deleting fails, that is a warning,
and the next new transcription tries again. By hand:

```bash
swamp behavior run muscriptor prune                                    # only says what would go
swamp behavior run muscriptor prune --input dryRun:json=false --input weights:json=true
```

`weights` also deletes the other sizes. Both are downloaded again when they are needed.

## Good to know

- Only `install` and a download of something missing go online. The model runs with Hugging Face's library in offline
  mode, and the audio never leaves the machine. Newer weights are only fetched by `install`.
- It runs two programs, never through a shell: `uv`, and the Python of the environment uv made. They see only the
  variables listed in `_lib/process.ts`. `version` and `packagesBefore` are checked before they reach uv.
- If a download of the weights is stopped, the next try starts over, and unfinished `.incomplete` files stay in Hugging
  Face's cache. `install` with the newest weights out of reach keeps the ones there are: its record says which.
- If swamp is killed, the model stops too. A set-up that was killed leaves a `.part` folder, which `prune` deletes; uv
  may still be downloading into it for a while, so check that it is gone first.
- `forget {names}` deletes transcriptions.
- With `weightsRevision: null`, weights that `install` fetched later are used for new audio; audio already heard needs
  `again`.
- A note still sounding where the audio ends counts as 10 ms long, and so is left out. Don't cut a clip in the middle of
  one.
- `cutShort` in the record counts pieces of 5 s the model gave up on: notes are missing there.
- `installed` lists every package, to compare two machines by.

## Tests

`deno task test`: without uv, the network or the model.
