# steam-store — build plan

A swamp extension: a **general-purpose, read-only toolkit over the Steam storefront Web API**. One behavior per
endpoint, every documented parameter, ID kind and response flag exposed, no use-case opinions baked in.

`steamstats` (find "Overwhelmingly Positive" games with few reviews) is **not** what the extension builds. It is the
first _use case_ rebuilt **on top of** the toolkit — a workflow + report that encode their criteria as data (a CEL
selector and tag groups, not code) — and it doubles as the integration test and the worked example for anyone composing
a different query, a different filter, an image pull, or anything else the API supports.

Status (2026-11-03): **steps 1–7 executed.** All behaviors, the report, the workflow, fixtures, 79 tests and the
mutation ledger (12/12 killed) are in. Step 8 live smoke done 2026-11-03 (`deno task test:live` and the `live-smoke`
workflow; see testing-methodology "Live tests"); push remains opt-in. Deviations from this plan are listed under
"Build-time decisions" at the end. Reference spec lives at `/home/aaddrick/source/steamstats` (untouched); API facts
below come from its `docs/api/`.

## Name: `@aaddrick/steam-store`

Registry survey (`swamp extension search`): `@reset/steam` exists but is a **different domain** — it uploads game builds
via steamcmd. This extension is read-only storefront querying under `@aaddrick`, so there is no collision; a distinct
name avoids confusion. Once decomposed it is a toolkit over `IStoreQueryService`, `IStoreService`,
`IStoreBrowseService`, `ISteamUserStats`, the store `appdetails` endpoint and the store-item CDN, so `steam-store`
describes it better than "steamstats".

**Resolved (was "to confirm at build time"):** two-slash type names are valid. The installed swamp CLI
(`20261025.010734.0`) validates behavior type, definition and extension names against
`^@[a-z0-9_-]+/[a-z0-9_-]+(/[a-z0-9_-]+)*$` — explicitly documented in its source as "@collective/name or
@collective/name/subname/...". The hyphen fallback is dropped. Behavior types:

`@aaddrick/steam-store/{catalog, taglist, items, media, categories, players, details, select}`

**Location:** new sibling repo `/home/aaddrick/source/steam-store`. The original `steamstats/` stays as the reference
spec.

## Design rule: toolkit vs. use case

- No steamstats-specific default, constant, or filter lives in a behavior. Behaviors expose the API; opinions live in
  workflow inputs.
- Anything a parameter can decide is a parameter: filters, sorts, ID kinds, `data_request` flags, languages, country
  codes, asset names.
- The use case encodes its criteria as **data** (a CEL selector plus tagid groups), so a different user gets different
  results with zero new code — that is the test of "general-purpose".

## Repo layout

```
steam-store/
  manifest.yaml            name @aaddrick/steam-store; behaviors + reports;
                           platforms linux x86_64/aarch64; SPDX license,
                           description, repository, README in additionalFiles
  deno.json                fmt lineWidth 120, lint recommended
  README.md                toolkit overview + per-behavior usage + the
                           steamstats walkthrough as example #1
  docs/
    plan.md                this file
    testing-methodology.md adapted from the BATS doc (see below)
    api-notes.md           distilled from steamstats/docs: undocumented
                           endpoints, unverified enums, excluded endpoints
  extensions/
    lib/
      steam.ts             GET client: input_json builder, .response unwrap,
                           5 retries at 10/20/30/40/50 s backoff, 120 s timeout,
                           error classification (EResult-aware), injectable
                           fetch + baseUrl override (test seam)
      schemas.ts           Zod: StoreItem, ReviewSummary, Query page,
                           GetTagList (incl. empty), Categories, Players
      enums.ts             DECK_COMPAT, APP_TYPE, REVIEW_SCORE_LABELS,
                           CONTENT_DESCRIPTORS, EResult; centsToDollars(),
                           unixToUtcDate()
      rows.ts              PURE StoreItem → flattened row (mutation-test target)
      select.ts            PURE selector/tagGroup/sort/project functions
                           (mutation-test targets)
    behaviors/steam-store/
      catalog.ts  taglist.ts  items.ts  media.ts
      categories.ts  players.ts  details.ts  select.ts
    reports/
      rows-summary.ts      model-scope report on select: row count + histograms
                           over categorical fields (generic; the README snapshot
                           is this report applied to the OP rows)
  workflows/
    workflow-find-op-games.yaml   created via `swamp workflow create
                           find-op-games --json` — never hand-written; the
                           scaffold's assigned id is preserved
  fixtures/                trimmed captured real responses: one Query page,
                           GetTagList (full + empty), GetItems (all five ID
                           kinds), GetStoreCategories, players (200 + 404),
                           appdetails; plus crafted near-miss rows for select
  (tests colocated as *_test.ts)
```

## Primitives — one behavior per endpoint, every documented parameter exposed

Globals are per behavior and match what each endpoint actually accepts (no shared kitchen-sink schema): `catalog`,
`items` and `media` take `language` + `country_code`; `taglist` and `categories` take `language` only; `players` takes
neither; `details` takes its own `cc` / `l` names. All take an optional `baseUrl` test seam (`media` also `cdnBase`).
Every method's JSDoc marks its verification level: schema-verified vs. live-smoke-verified.

| Type           | Endpoint                                    | Methods         | Surface                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | ------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `…/catalog`    | `IStoreQueryService/Query`                  | `query`, `scan` | `query`: one page — `start`, `count` (≤ 1000; the server clamps larger), `sort` (int, default `2`; JSDoc carries the stability table: omitted = random order, 1 = unstable order, 2/4 = stable, 3/5–13 = unstable, none sort by review count), full `type_filters` (all booleans; `include_videos` is exposed but documented as a **no-op** — same total as unfiltered), `released_only`, full `data_request` (all flags; `include_tag_count` is an int). Response stored raw (`metadata`, `ids`, `store_items`). `scan`: sweeps pages — `delay`, `maxPages`, `fromPage`; per-page resource instances + a `scan-meta` marker (see storage decisions); dedupes by appid, drops `success != 1` / `is_coming_soon`; progress lines to a `scanLog` file spec |
| `…/taglist`    | `IStoreService/GetTagList`                  | `sync`          | `language` global; sends `have_version_hash` from the previous sync's resource. Empty response — the documented shape is `{"response": {}}`, byte-identical to the missing-`language` response, so `language` is always sent — means "unchanged": keep the prior cache **and prior hash** (the empty response carries no new one). Writes `{versionHash, byId}`                                                                                                                                                                                                                                                                                                                                                                                          |
| `…/items`      | `IStoreBrowseService/GetItems`              | `get`           | `ids`: any of the **five verified ID kinds** — `appid`, `packageid`, `bundleid`, `tagid`, `creatorid`, exactly one key per object — chunked at **100** per call (100 verified in normal use, 250 also seen, ceiling unverified; chunk conservatively regardless); full `data_request`; response stored raw, order preserved                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `…/media`      | CDN (via `items` + `include_assets`)        | `download`      | Resolves asset URLs through `items` and fetches from `https://shared.akamai.steamstatic.com/store_item_assets/` + `asset_url_format` with `${FILENAME}` replaced — the **only URL construction verified live** (2026-11-03, Hades `header.jpg` → 200). Asset names: `main_capsule`, `small_capsule`, `header`, `hero_capsule`, `library_capsule(_2x)`, `library_hero(_2x)`, `page_background`, `raw_page_background`, `community_icon`. Each file written as a file output with its image content type. Screenshot and trailer URL construction is **unverified** — deliberately not implemented; recorded in api-notes as a future verified addition                                                                                                    |
| `…/categories` | `IStoreBrowseService/GetStoreCategories`    | `sync`          | `language` → `{id: {name, type, internal_name}}` map (72 categories, type 0–3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `…/players`    | `ISteamUserStats/GetNumberOfCurrentPlayers` | `get`           | `appid`; HTTP 404 / `result: 42` is surfaced as an honest "no match" error, never as `0` players                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `…/details`    | `store.steampowered.com/api/appdetails`     | `get`           | Per-app primitive (bulk only works with `filters=price_overview`; the cited ~200 req/5 min limit is unverified — stated in JSDoc). Args `appid`, `filters`; returns the raw `data` block. Adds metacritic, genres, requirements — fields the storefront services don't return                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `…/select`     | pure logic over stored catalog data         | `select`        | **Fully generic — no OP defaults.** Args: `selector` (CEL over the flattened row, via `createCelEnvironment`), `tagGroups` (`{name: tagids[]}` → one boolean row field per group plus a joined-name column), `sortBy` (`[[field, dir], …]`), `columns` (CSV projection, default all fields). Globals name the `catalog` and `taglist` instances to read via `readModelData`. Writes a `rows` resource and a `csv` file (real CSV serializer — `short_description` contains embedded newlines)                                                                                                                                                                                                                                                            |

Excluded, documented in `api-notes.md`: `appreviews` (returns 302 to the store front page — broken), SteamSpy
(third-party estimates, not the storefront API).

## Row shape (`lib/rows.ts`)

Flatten a `StoreItem` into a CEL-friendly camelCase row: `appid`, `name`, `type`, `isFree`, `isEarlyAccess`,
`reviewScore`, `reviewCount`, `percentPositive` (from `summary_filtered`), `tagids[]`, `tagNames[]` (mapped through
taglist data **by tagid**, never by re-splitting a joined string), `contentDescriptorids[]`, `priceCents` /
`originalPriceCents` / `discountPct`, `releaseDate`, `developers[]`, `publishers[]`, `deckCompat`, `windows` / `mac` /
`linux` (absent → false), `shortDescription`, `url`. Matching is language-independent: selection and tag groups operate
on `tagids`, so the taglist language only affects display names.

## Storage decisions (`catalog.scan`)

- Default `data_request` for a full sweep = base + the six steamstats flags (`include_reviews`, `include_basic_info`,
  `include_tag_count: 20`, `include_all_purchase_options`, `include_release`, `include_platforms`) — ~2.9 MB/page, ~400
  MB total at ~135.6k games. All other flags are available; their cost is stated in JSDoc.
- Storage is **per-page resource instances** (`page-0000`…, each ≤ ~3 MB, individually Zod-validated) plus a `scan-meta`
  marker resource (`{totalMatchingRecords, dataRequest, paramsHash, startedAt, pages}`). A sweep that throws at page 130
  keeps pages 0–129; resume via `fromPage`. A restart from page 0 deletes page instances it does not rewrite.
- Throw-before-write per page: a page that fails validation is not persisted; an item with no `summary_filtered` is
  excluded by the use case's selector, never emitted with a defaulted 0.

## The steamstats use case — rebuilt on the toolkit

Everything OP-specific is data in the workflow, not code in a behavior:

- **Workflow** `find-op-games` (created via `swamp workflow create
  find-op-games --json`): `taglist.sync` parallel
  with `catalog.scan` → `select.select` → an explicit **assert gate** step (reds on missing/empty rows or schema
  mismatch — the `continue-on-error` lesson: never trust a step's own status).
- **Inputs**: `maxReviews` (default 2000, exclusive bound).
- **Selector** (CEL, carried in the workflow YAML):
  `reviewScore == 9 && reviewCount < ${{ inputs.maxReviews }} && !sexual &&
  !(3 in contentDescriptorids || 4 in contentDescriptorids)`
  — score `9`, not the localized label; `tagGroups`:
  `{sexual: [12095, 9130], nonGame: [8013, 87, 13906, 84, 872, 1027, 784, 809,
  1445, 5407, 1320952]}` — tagid
  constants from the reference docs, so nothing breaks if the taglist is synced in another language. `sortBy`:
  `percentPositive` desc, then `reviewCount` desc. Column order = the steamstats CSV schema.
- **Report** `rows-summary` (model-scope, default report on the `select` type): generic row count + histograms over the
  categorical fields present (percent-positive buckets, deck compat, platforms, free, discounted). The README results
  snapshot is this report applied to the OP rows — no OP-specific code in the report either.

## Testing methodology — adapting the BATS doc to Deno/TS + swamp

Source: `claude-desktop-debian/docs/learnings/test-methodology-and-coverage.md`. Same through-line: _a green test proves
nothing until it fails on broken code._ Ships as `docs/testing-methodology.md` plus `*_test.ts` that embody it.

| BATS trap (bash)                                                          | steam-store analog (Deno/TS + swamp)                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run` subshells away the mutation → assert the side effect, not `$output` | Assert `getWrittenResources()` / `getWrittenFiles()` / `getDeletedResources()` from `createModelTestContext` — the real side effect — not just logger output and return values                                                                                                                                                                                                                                                                                                            |
| Anchor needs a near-miss fixture one char from matching                   | Boundary fixtures one unit from each cutoff: `reviewCount` 1999 (kept) vs 2000 (dropped); `reviewScore` 9 (kept) vs 8 (dropped); **95% positive with 400 reviews → score 8 → dropped** — the fixture that distinguishes score-based selection from a percent-based reimplementation (a `percentPositive >= 95 && reviewCount >= 500` mutant would wrongly keep it); tagid near-misses: Nudity `6650` alone (kept) vs Sexual Content `12095` (dropped); descriptor 1 (kept) vs 3 (dropped) |
| A stub mirroring the prod call can't catch a change to it                 | Mock `fetch` for most tests, but **every** behavior gets ≥ 1 real-parse test on a captured fixture (real Zod parse + real `input_json` builder + real enum map), so a renamed field or dropped param is caught — the stub must not answer a shape the real parser would reject                                                                                                                                                                                                            |
| `[PASS]` must mean read-and-verified                                      | A review-less item is excluded, never written with a defaulted 0 — "better no row than a green pass on data we couldn't read"; a fixture item without `summary_filtered` asserts nothing is written                                                                                                                                                                                                                                                                                       |
| Poll predicate must be identical to the production predicate              | Row building and selection consume one shared `tagids` array; a comma-bearing-tag-name fixture proves a re-split joined-string form would diverge                                                                                                                                                                                                                                                                                                                                         |
| Host-state isolation                                                      | Deno tests do no network, no `Deno.env`: inject `fetch` / `baseUrl` / `cdnBase`; a stray real request to `api.steampowered.com` is a bug                                                                                                                                                                                                                                                                                                                                                  |
| `continue-on-error` renders failure green                                 | swamp's `allowFailure: true` does the same, so the workflow carries an explicit `assert` gate step — and a **workflow structural test** (`workflows/workflow-find-op-games_test.ts`, the `ci-release-job.bats` analog) loads the YAML, asserts scan/taglist precede select, select precedes the gate, the gate is an assert step, and the select step's args carry a selector mentioning `reviewScore` — deleting the gate or weakening the selector reds it                              |
| Negative assertions must reach the harness                                | `assertThrows` / `assertRejects`, never a bare `try/catch` that swallows                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Name the verification level honestly                                      | Per-method JSDoc + the smoke report mark schema-verified vs live-smoke-verified; api-notes.md carries the reference docs' "unverified" table forward                                                                                                                                                                                                                                                                                                                                      |
| The mutation check is the gate                                            | `docs/testing-methodology.md` keeps a **mutation ledger**: each row = guarded rule → one-line mutation → **named test** → expected failure. `deno test` is trusted only after the ledger reproduces                                                                                                                                                                                                                                                                                       |

**Mutation ledger (initial rows; each names the test that must red):**

| Guarded rule                                   | Mutation                                                   | Test that reds                                                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Selector is applied per row                    | skip `selector` evaluation                                 | `select_test` "returns unfiltered rows when selector given"                                                                 |
| `maxReviews` is exclusive                      | `<` → `<=` in the workflow's selector                      | use-case boundary test "reviewCount 2000 dropped"                                                                           |
| Row exposes `reviewScore` (not recomputed)     | `rows.ts` drops the field / select recomputes from percent | "95% @ 400 reviews is dropped"                                                                                              |
| Tag groups match tagids                        | off-by-one tagid in `sexual` group                         | "Nudity-only row kept, Sexual Content dropped"                                                                              |
| Gate step exists and gates                     | delete the assert step from the YAML                       | `workflow-find-op-games_test` "gate present and last"                                                                       |
| Criteria live in the workflow, not code        | weaken the YAML selector to percent-based                  | use-case selector test (parses the YAML's select args, runs `select` over fixture rows, asserts the expected keep/drop set) |
| Retry actually retries                         | drop an attempt / shorten backoff                          | `steam_test` "backoff count and delays"                                                                                     |
| Empty `have_version_hash` response = unchanged | invert to "cache invalid"                                  | `steam_test` "empty response keeps cache and hash"                                                                          |

Test files: `lib/{rows,select,enums,steam}_test.ts` (boundaries, builder, backoff, unwrap, error classes, empty-path),
`behaviors/{catalog,taglist,items,media,categories,players,details,select}_test.ts` (via `createModelTestContext` plus
injected fetch, asserting written-resource/file side effects, dedupe, chunking, review-less exclusion, 404 honesty),
`reports/rows-summary_test.ts`, `workflows/workflow-find-op-games_test.ts` (structural).

## Execution order (when approved)

1. `swamp repo init` in this dir; `deno.json`.
2. `lib/` → `deno check`.
3. Behaviors → `deno check` → `swamp behavior type search` registration.
4. Use case: `swamp workflow create find-op-games --json`, edit the scaffold; `rows-summary` report attached to the
   `select` type.
5. Adversarial-review gate (mechanical checks first).
6. Tests + fixtures → `deno test`; reproduce the mutation ledger.
7. `swamp workflow validate @aaddrick/steam-store/find-op-games`.
8. Live smoke test: **done 2026-11-03** (contract suite + `live-smoke` workflow; it found and fixed the
   global-args/strict-schema incompatibility, see api-notes). (opt-in later) `swamp extension push`.

## To confirm at build time

- **`createModelTestContext` cross-behavior support**: does its context implement `readModelData`, and can another
  behavior's data be seeded? The docs describe seeding only `storedResources` (for `readResource`). If not supported,
  `select` needs an injectable data-reader seam — decide before writing `select`, since its whole data path is
  `readModelData`.
- GetItems batch ceiling stays unverified; chunk at 100 regardless.
- `media` beyond `asset_url_format` (screenshots, trailers): URL construction unverified — implement only the verified
  route first, add the rest only after a live check.

Resolved at review time (2026-11-03): two-slash type names valid (see Name); `have_version_hash` empty response is
`{"response": {}}` (already documented in `steamstats/docs/api/tag-list.md`).

## Manifest & publishing hygiene

`manifest.yaml`: CalVer version via `swamp extension version`; SPDX `license:` + LICENSE file; `description:`;
`repository:` URL; README in `additionalFiles`; behaviors + reports lists; platforms linux x86_64/aarch64. An `upgrades`
entry accompanies any version bump (push warns without one). Publishing is opt-in and out of scope for the initial
build.

## Build-time decisions (2026-11-03)

- **`createModelTestContext` cross-behavior support: no.** `readModelData` is stubbed to `[]` and there is no
  `deleteResource`. Resolved without a production seam: tests assign both onto the (plain-object) context in
  `fixtures/helpers.ts`. `select` keeps `readModelData` as its only data path.
- **Retry policy:** 1 attempt + 5 retries at 10/20/30/40/50 s (the Python script slept after its last attempt too).
  408/429/5xx, network errors, non-JSON bodies and a missing `.response` retry; other statuses fail at once.
  `Retry-After` is honoured when longer than the backoff.
- **Strict arg schemas** for `data_request` / `type_filters`, because Steam silently ignores unknown keys.
- **`taglist`** only sends a cached hash when the cached table is in the same language (an "unchanged" answer would
  otherwise keep names in the wrong language). `force` refetches.
- **`select`** gained: `onError` (CEL errors on `null` comparisons), a `columns` entry form `{field, header, join}`
  (needed for the steamstats headers and `"; "`-joined developers), `csvBooleans`, `allowPartial`, and `source` /
  `sourceComplete` on its output (truncation honesty). Besides scan pages it also reads `query` and `items` data.
- **Row fields** added beyond the plan: `itemType`, `id`, `reviewScoreLabel`, `price` / `originalPrice` (display
  strings), `releaseTimestamp`, `deckCompatLabel`. Absent review data is `null`, never `0`.
- **`scan-meta`** gained `highWater` (bounds stale-page deletion across interrupted runs), `uniqueItems` and `complete`.
- **`media`** drops `community_icon`: it is a hash, not a filename, so the verified `asset_url_format` route does not
  apply.
- **Placeholders to confirm before any push:** `license: MIT` (+ LICENSE copyright "aaddrick") and
  `repository: https://github.com/aaddrick/steam-store`.
