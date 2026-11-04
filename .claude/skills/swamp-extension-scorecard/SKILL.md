---
name: swamp-extension-scorecard
description: Use when checking a swamp extension in a subfolder of this repo against the Swamp Club scorecard (README, code example, substantive README, symbols documented, slow types, dependency trust, secrets in a vault, description, platforms, license, verified public repository), before `swamp extension push`, or when a published extension shows a grade below expectations.
---

# Swamp Extension Scorecard

## Overview

The Swamp Club scorecard has 11 rows. `swamp extension quality` scores 10 of
them locally and marks "Verified public repository" as **provisional**: it
only checks that the URL looks right. The registry later calls the host's API,
and a URL that 404s loses 2 points after you publish. `scorecard.py` runs the
CLI, maps its factors onto the 11 rows, and settles the repository row the same
way the registry does.

**Only the tool output counts as evidence.** Don't mark a row earned because
the README "looks fine". Run the script.

## Run it

```bash
python3 -I .claude/skills/swamp-extension-scorecard/scorecard.py <extension-dir>          # table
python3 -I .claude/skills/swamp-extension-scorecard/scorecard.py <extension-dir> --json   # for agents
```

`<extension-dir>` is the subfolder that holds `manifest.yaml` (e.g.
`steam-store`). Exit `0` means all 11 rows are earned and `1` means at least
one is missing. `2` is a tool error (no manifest, or `swamp` missing or
unauthenticated).

## Rows → factors → fix

| Row (pts) | CLI factor(s) | Earned when | Usual fix | Writer |
|---|---|---|---|---|
| Has README or module doc (2) | `has-readme` | `README.md` beside manifest or bare basename in `additionalFiles` | add README, list it bare | `swamp-readme-writer` |
| README has a code example (1) | `readme-example` | ≥1 fenced block | add a `sh` usage block | `swamp-readme-writer` |
| README is substantive (1) | `rich-readme` | ≥500 bytes **and** ≥2 fenced blocks | add Installation + Usage blocks | `swamp-readme-writer` |
| Most symbols documented (1) | `symbols-docs` | ≥80% of exports in entrypoints have JSDoc (`deno doc --json`) | JSDoc every export, `@module` header | `swamp-jsdoc-writer` |
| No slow types (1) | `fast-check` | always (deprecated) | none | — |
| Dependencies pass trust audit (2) | `dependency-trust` | no HIGH/CRITICAL CVE, deprecated, missing or loose-pinned `npm:`/`jsr:` | pin exact versions (`npm:zod@4.6.7`) | — |
| Docs keep secrets in a vault (1) | `secret-safe-docs` | no secret literal in fenced blocks, manifest description or `.describe()` strings | `${{ vault.get(<vault>, <key>) }}`; `swamp vault put <vault> <key>` (prompts) | any writer |
| Has description (1) | `description` | manifest `description:` non-empty | write the registry description | `swamp-manifest-description-writer` |
| Platforms (2) | `platforms` (older rubrics: `-one` + `-two`) | `platforms:` declared; rubric v4 gives 2/2 for `[]` or any non-empty list (older rubric.md says one entry = 1/2; trust the CLI) | declare `[]` unless truly platform-bound | — |
| License (2) | `has-license` + `license-file` | valid SPDX `license:` **and** LICENSE/COPYING file (bare basename) packaged | `license: MIT` + `additionalFiles: [LICENSE]` | — |
| Verified public repository (2) | `repository-verified` | `repository:` is https on github/gitlab/codeberg/bitbucket and the API says public | point at the repo that actually holds the code | — |

## Reading the output

- **Local cross-checks** are not points, but each one predicts a lost point
  or a broken link. A `repository` that matches no git remote usually means
  the URL names a repo that doesn't exist. Official extensions point at the
  monorepo root (`https://github.com/swamp-club/swamp-extensions`), not a
  per-extension repo.
- **Review-rule warnings** (`uncatalogued-model`, `testing-completeness`,
  `behavior-spelling`, …) cost no points. Report them separately so they
  don't get mixed in with scorecard failures.
- `docAnalysisError` non-null means `deno doc` failed. Fix that before adding
  JSDoc. Until it's fixed, nothing counts as documented.

## Common mistakes

- Treating `swamp extension quality`'s `percentage: 100` as "all rows
  earned". That score excludes provisional points. Read the repository row.
- `additionalFiles: [docs/README.md]` lands nested and earns nothing. Use
  bare basenames.
- `license: MIT` with no LICENSE file packaged scores 1/2 on the License row.
- Trusting `references/quality/rubric.md` over the CLI. The CLI carries the
  current rubric version (`rubricVersion` in the JSON). When they disagree,
  the CLI wins.
- A bare `"zod"` import with an import map fails `bare-specifiers` in the
  hermetic scorer. Use the inline `npm:zod@<exact>` specifier.
- A secret literal in a README code block (`--global-arg apiKey=sk-...`) fails
  `secret-safe-docs` even when the surrounding text says to use a vault.
