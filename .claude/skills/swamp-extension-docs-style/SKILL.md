---
name: swamp-extension-docs-style
description: Use when writing or revising a swamp extension's README.md, manifest.yaml description, or TypeScript JSDoc so it reads like the official swamp-club/swamp-extensions docs, or when docs fail Swamp Club scorecard rows (README, code example, substantive README, symbols documented, description, secrets in a vault).
---

# Swamp Extension Docs Style

Distilled from the hand-written extensions in
`github.com/swamp-club/swamp-extensions` (`typesafe-ai`, `vault/*`, `git`,
`ssh`, `container-image`, `cve/*`, `agent-sessions`). Generated `model/` docs
are not the reference.

## Voice

- Plain, declarative, present tense. Say what the extension **does**:
  "Stores, retrieves, deletes, and lists secrets by shelling out to the
  official `op` CLI." Avoid "This powerful extension lets you…".
- Concrete nouns: commands, flags, resource names, error strings, HTTP
  endpoints, file paths, all in backticks.
- State limits and failure behaviour outright: "Failed requests throw before
  any data is written", "A clean result does not rule them out". When a
  feature is unverified, say so.
- Short paragraphs (2–5 lines, wrapped at ~80 cols). No emoji, no marketing,
  no "simply"/"just"/"easily". Use American spelling, except where upstream
  uses British spellings in identifiers (`honour` appears in prose; match the
  file you're editing).
- Second person for instructions ("Store your API key in a vault"). Third
  person for behaviour ("The model calls…").
- An em dash (`—`) joins term and explanation in lists and tables:
  "`item-name` — reads the `password` field".

## README.md skeleton

Order matters less than coverage, but this is the common spine:

````markdown
# @collective/name

One paragraph: what it wraps, how (CLI/REST/SDK), what lands in swamp data.
Link the upstream product on first mention.

## Installation

```sh
swamp extension pull @collective/name
```

## Prerequisites | Credentials | Configuration   (whichever apply)

## Usage
Short lead-in sentence, then a fenced block, per task. Prefer
`swamp behavior create` / `swamp behavior run` (`swamp model …` is the
older alias; match what the extension's own CLAUDE.md/README already uses).

## Methods            | Method | What it does |
## Global arguments   | Argument | Default | Purpose |
## Stored data / Resources   | Spec | Instance | Key attributes |, with a CEL example
## How it works       mechanics, retries, failure semantics, pre-flight checks
## License
````

Rules that earn scorecard points:

- **≥2 fenced code blocks and ≥500 bytes.** Installation and one Usage block
  already clear it. Tag blocks `sh`, `bash`, `yaml` or `json`.
- Tables use `| A | B |` with a header rule. Method names, specs and args go
  in backticks.
- Show workflow wiring with a CEL guard in a `yaml` block:
  `guard: ${{ data.latest("<inst>", "<spec>-<name>").attributes.<field> > 0.8 }}`
- `## License` closes the README in one line, for example
  `MIT — see [LICENSE](./LICENSE) for details.` Name the license actually in
  the manifest. Never copy the AGPL wording from upstream.

## Manifest `description:`

This is the registry page body, the "module doc". Upstream writes it as a
YAML block scalar (`description: |`) that is a **condensed README**:

1. A 1–3 sentence opening paragraph (the same lead as the README, tightened).
2. Optional `## Highlights` bullets for non-obvious behaviour.
3. `## Methods` table (`| Method | What it does |`).
4. `## Credentials` / `## Authentication` / `## Prerequisites` when relevant.
5. `## Usage` with one fenced `bash` block of 3–8 commands.
6. Closing line: "See the bundled README for the full argument reference and
   worked examples."

Keep it under ~60 lines. A one-line description earns the point but reads
thin next to official extensions.

## JSDoc (TypeScript)

- Every entrypoint starts with a module block: one summary sentence, a
  paragraph on what it stores and how workflows use it, then `@module`.
- Every export gets a one-line `/** … */`, written as a noun phrase for
  schemas and types ("Arguments for the `score` method.", "Stored output of
  `noul`.") and an imperative verb for functions ("Resolve the API key from
  global arguments or the environment."). Add `@throws` when it throws on
  purpose.
- Zod `.describe()` strings are user-facing help. Write full sentences that
  say how to pass structured values
  (`Pass with --input criteria:json='[...]' or --input criteria=@file.json.`).
- Don't touch logic, signatures or formatting. Doc comments only.

## Secrets (scorecard: "Docs keep secrets in a vault")

Inside fenced blocks, in the manifest description and in `.describe()` strings:

```sh
swamp vault create local_encryption myvault --json
echo "$API_TOKEN" | swamp vault put myvault API_TOKEN --json      # value from a shell variable
swamp behavior create @collective/name inst \
  --global-arg 'apiKey=${{ vault.get("myvault", "API_TOKEN") }}'
```

Never write a literal token, `KEY=value` with a real-looking value,
`vault://`, `{{ vault … }}` without the `$`, or `swamp vault set`.

## Checklist before handing back

- [ ] Every command shown exists. Check with `swamp help <cmd>` or
      `swamp behavior type describe <type> --json`.
- [ ] Method, argument and resource names match the source.
- [ ] License wording matches `manifest.yaml`.
- [ ] `python3 -I .claude/skills/swamp-extension-scorecard/scorecard.py <dir>`
      shows the doc rows earned.
