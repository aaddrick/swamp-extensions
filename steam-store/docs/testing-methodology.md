# Testing methodology

Adapted from `claude-desktop-debian/docs/learnings/test-methodology-and-coverage.md`
(BATS) for Deno/TypeScript and swamp. Same rule throughout: **a green test proves
nothing until it fails on broken code.**

## Running

```sh
~/.swamp/deno/deno task test          # deno test --allow-read=. --deny-net --deny-env
~/.swamp/deno/deno run --allow-read=. --allow-write=. --allow-run tools/mutation-ledger.ts
```

`--deny-net` and `--deny-env` are part of the contract, not decoration: a stray
request to `api.steampowered.com` or a read of the host environment fails the run.
Every HTTP call goes through an injected `fetch` (`_http` on method args) and an
overridable `baseUrl` / `cdnBase`.

## Traps and how this repo handles them

| BATS trap | Here |
|---|---|
| `run` subshells away the mutation; assert the side effect | Tests assert `getWrittenResources()`, `getWrittenFiles()` and deleted instances, not just logs or return values. |
| An anchor needs a near-miss fixture | `fixtures/near-miss.ts`: one unit from each cutoff, built from a real captured item. 1999 vs 2000 reviews; score 9 vs 8; **95 % at 400 reviews (score 8)**, which a percent-based reimplementation would keep; Nudity `6650` alone vs Sexual Content `12095`; descriptor 1 vs 3/4; no review summary. |
| A stub that mirrors the prod call catches nothing | Every behavior has at least one test on a **captured real response** in `fixtures/` (real Zod parse, real `input_json` builder, real enum maps). Fixtures were captured 2026-11-03 with small page sizes. |
| `[PASS]` must mean read-and-verified | A missing `summary_filtered` yields `reviewScore: null`, never `0`; a test proves such an item is not written by a score selector. |
| Poll predicate ≠ production predicate | Rows carry one `tagids` array; names and tag groups both derive from it. A comma-bearing tag-name test proves names are never re-split. |
| Host-state isolation | `--deny-net --deny-env`; injected fetch and sleep; no real backoff waits. |
| `continue-on-error` renders failure green | swamp's `allowFailure: true` would do the same. The workflow ends in an `assert` gate that re-checks every output row, and the structural test fails if the gate goes missing or any step allows failure. |
| Negative assertions must reach the harness | `assertRejects` / `assertThrows` only, never a swallowing `try/catch`. |
| Name the verification level | Each behavior's module doc states schema-verified vs live-verified; `docs/api-notes.md` carries the unverified table. |
| The mutation check is the gate | The ledger below is executable: `tools/mutation-ledger.ts`. |

## Harness facts found while building

- `createModelTestContext` (`@swamp-club/swamp-testing` 0.20261030.68) stubs
  `readModelData` as always `[]` and has **no** `deleteResource` /
  `getDeletedResources`, despite the docs. The context is a plain object, so
  `fixtures/helpers.ts` assigns both; production code needs no extra seam.
- `ctx.createCelEnvironment()` compares JS numbers against int literals fine;
  comparing `null` (`null < 2000`) is a "no such overload" error, which is why
  `select` has an explicit `onError` policy.

## Mutation ledger

Each row: guarded rule → one-line mutation → the test that must go red.
`tools/mutation-ledger.ts` applies each mutation, checks the test was green
first, requires it to fail, then restores the file. Last run: **12/12 killed**
(2026-11-03).

| Guarded rule | Mutation | Test that reds |
|---|---|---|
| Selector is applied per row | skip selector evaluation in `selectRows` | `select_test` "applies the selector: rows that do not match are dropped" |
| `maxReviews` is exclusive | `<` → `<=` in the workflow selector | workflow test "reviewCount 2000 dropped, 1999 kept" |
| Row exposes `reviewScore` (not recomputed) | `rows.ts` derives the score from percent | workflow test "95% @ 400 reviews is dropped (score 8)" |
| Tag groups match tagids | `12095` → `12096` in the `sexual` group | workflow test "Nudity-only row kept, Sexual Content dropped" |
| Gate step exists and gates | gate task `assert` → `behavior` | workflow test "gate present and last" |
| Criteria live in the workflow | YAML selector becomes `percentPositive >= 95` | workflow test "criteria live in the workflow" |
| Retry actually retries | drop the 50 s retry | `steam_test` "backoff count and delays" |
| Empty `have_version_hash` response = unchanged | treat it as "no cache" | `taglist_test` "empty response keeps cache and hash" |
| Review-less item is never a defaulted 0 | `reviewScore ?? 0` | `select_test` "a review-less item is excluded by a score selector" |
| 404 / result 42 is an error | return success on 404 | `lookups_test` "real 404 / result 42 is a no-match error" |
| Resume seeds dedupe | skip seeding `seen` from stored pages | `catalog_test` "scan: resume requires matching parameters…" |
| A page failing validation is not persisted | `parse` → lenient `safeParse` | `catalog_test` "scan: a page that fails validation is not written" |

Add a row whenever a rule is added; a rule without a killing test is not guarded.
