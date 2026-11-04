# Testing methodology

Adapted from `claude-desktop-debian/docs/learnings/test-methodology-and-coverage.md`
(BATS) for Deno/TypeScript and swamp. Same rule throughout: **a green test proves
nothing until it fails on broken code.**

## Running

```sh
~/.swamp/deno/deno task test          # deno test --allow-read=. --deny-net --deny-env
~/.swamp/deno/deno run --allow-read=. --allow-write=. --allow-run tools/mutation-ledger.ts
~/.swamp/deno/deno task test:live     # opt-in, real network: see "Live tests" below
swamp workflow run live-smoke         # opt-in, real network, through swamp
```

`--deny-net` and `--deny-env` are part of the contract, not decoration: a stray
request to `api.steampowered.com` or a read of the host environment fails the run.
Every HTTP call goes through an injected `fetch` (`_http` on method args) and an
overridable `baseUrl` / `cdnBase`.

## Live tests (opt-in)

The offline suite proves the code against what Steam returned on 2026-11-03.
It cannot notice Steam changing, and it calls `execute` directly, so it cannot
notice how swamp itself feeds a behavior. Two opt-in layers cover that. Neither
runs in `deno task test`, and neither is part of the mutation ledger: their
verdict depends on a third party's servers on the day, so a "mutation killed"
there could just as well be Steam being down, and a survivor could be Steam
returning a value that happens to satisfy the mutant. The ledger stays
deterministic; the live layers answer a different question ("does the real
API still match the captures and the code?").

**1. Live contract suite**: `live/steam_live.ts`.

```sh
~/.swamp/deno/deno task test:live
# deno test --allow-read=. --allow-net=api.steampowered.com,store.steampowered.com,shared.akamai.steamstatic.com
#           --deny-env --deny-write --deny-run --deny-ffi live/steam_live.ts
```

- Network is limited to the three hosts the code uses (`API_BASE`,
  `STORE_BASE`, `CDN_BASE` in `lib/steam.ts`); no env, no writes. Fixtures are
  read for comparison and never written.
- The file name does not match Deno's default test glob
  (`{*_,*.,}test.{ts,…}`), so `deno task test` never picks it up; the task names
  it explicitly. `live/drift_test.ts` (the drift helper's own tests) does match
  and runs offline with the rest.
- Production paths: every behavior runs through its real `execute`, with
  arguments parsed by its own schemas and a `testContext`, and **no** `_http`
  seam: real `fetch`, real retry and backoff, real Zod parsing. The only
  addition is a pass-through on `globalThis.fetch` that counts requests and
  spaces them ≥ 3 s apart on the API and store hosts (1 s on the CDN), with a
  hard cap of 40 requests.
- Coverage: catalog `query` (3 items, same request as the capture) and past
  the end; `scan` to completion on a 17-item filter, then resumed into the empty
  end-of-results page; GetTagList raw (drift), `sync` full then "unchanged" with
  the stored hash, and the no-`language` `{}`; `items` for all five ID kinds plus
  a nonexistent appid (success 15, appid 0, empty name; tag
  `asset_url_format: ""`); `media` Hades header (200, `image/jpeg`, JPEG magic
  bytes) and a tag reported missing; categories raw (drift) and `sync` (types
  0–3); players raw (drift), a popular app, the 404 / result 42 case and a
  0-player app; `details` for Hades (drift), `success: false`, a free app with
  `filters=price_overview` (`data: []`) and comma-separated `appids` (400 without
  the filter, 200 with it).
- Drift (`live/drift.ts`): compares structure, not values. Each JSON path
  (array elements collapse to `[]`) with the types seen there. A `required`
  path that is missing live, or any `required`/`typed` path whose live type was
  never captured, fails with a readable list. A captured path absent live, or a
  new live path, is a printed warning: Steam omits default values, so absence
  alone usually means a value changed. A `required` path the capture itself
  lacks is a rule error (throws), so a rule cannot pass vacuously.
- Size and time: 20 tests, 22 requests, about 95 s.

**2. End-to-end smoke through swamp**: `workflows/workflow-live-smoke.yaml`.

```sh
swamp workflow validate live-smoke
swamp workflow run live-smoke
# on failure: swamp report get @swamp/workflow-summary --workflow live-smoke --json
```

Every behavior method runs once with tiny arguments (9 requests), then
`select` over the scanned data and an `assert` gate that reads every
behavior's stored output. It creates auto-definitions `smoke-catalog`,
`smoke-scan`, `smoke-taglist`, `smoke-items`, `smoke-media`,
`smoke-categories`, `smoke-players`, `smoke-details` and `smoke-select` in
`.swamp/` (gitignored). `workflows/workflow-live-smoke_test.ts` checks its
structure offline (each method exactly once, no `allowFailure`, the gate reads
every behavior). Do **not** use `find-op-games` as a smoke test: it sweeps
the whole catalog.

Its first run found a real bug the offline suite could not: swamp validates
method arguments with the global arguments merged in, so the strict method
schemas rejected 7 of 8 behaviors. Fixed by `acceptGlobalArgs`
(`lib/args.ts`), pinned by `behaviors/swamp_args_test.ts`; details in
`docs/api-notes.md`.

**Last green run of both layers: 2026-11-03** (contract suite 20/20, 22
requests, 95 s; `live-smoke` 10/10 steps, gate passed). Update this date when
you rerun them.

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
- swamp (20261025.010734.0) validates method arguments against the method
  schema with the definition's global arguments merged in, and routes
  `--input` keys by the method schema's shape. `createModelTestContext` does
  neither; only a real `swamp` run shows it (see "Live tests").
- `ctx.createCelEnvironment()` compares JS numbers against int literals fine;
  comparing `null` (`null < 2000`) is a "no such overload" error, which is why
  `select` has an explicit `onError` policy.

## Mutation ledger

Each row: guarded rule → one-line mutation → the test that must go red.
`tools/mutation-ledger.ts` applies each mutation, checks the test was green
first, requires it to fail, then restores the file. A `from` string
that matches zero or several times fails the run, so a row can't silently
mutate the wrong spot. Last run: **163/163 killed**
(2026-11-03). Paths drop the leading `extensions/` (other top-level folders such as `live/` and `workflows/` keep theirs), and
`behaviors/` is short for `behaviors/steam-store/`.

| Guarded rule | Mutation | Test that reds |
|---|---|---|
| Selector is applied per row | lib/select.ts: `if (!predicate) return { kept: [...rows], errors: [] };` → `if (true) return { kept: [...rows], errors: [] };` | lib/select_test "applies the selector: rows that do not match are dropped" |
| maxReviews is exclusive | workflows/workflow-find-op-games.yaml: `reviewCount < ${{ inputs.maxReviews }} && !sexual` → `reviewCount <= ${{ inputs.maxReviews }} && !sexual` | workflows/workflow-find-op-games_test "reviewCount 2000 dropped, 1999 kept: maxReviews is exclusive" |
| Row exposes reviewScore (not recomputed from percent) | lib/rows.ts: `const reviewScore = summary?.review_score ?? (summary ? 0 : null);` → `const reviewScore = summary ? ((summary.percent_positive ?? 0) >= 9…` | workflows/workflow-find-op-games_test "95% @ 400 reviews is dropped (score 8), so selection is score-based" |
| Tag groups match tagids | workflows/workflow-find-op-games.yaml: `sexual: [12095, 9130]` → `sexual: [12096, 9130]` | workflows/workflow-find-op-games_test "Nudity-only row kept, Sexual Content dropped" |
| Criteria live in the workflow, not code | workflows/workflow-find-op-games.yaml: `reviewScore == 9 && reviewCount < ${{ inputs.maxReviews }}` → `percentPositive >= 95 && reviewCount < ${{ inputs.maxReviews }}` | workflows/workflow-find-op-games_test "criteria live in the workflow: its selector keeps exactly the near-miss keepers" |
| Retry actually retries | lib/steam.ts: `[10_000, 20_000, 30_000, 40_000, 50_000]` → `[10_000, 20_000, 30_000, 40_000]` | lib/steam_test "backoff count and delays" |
| Empty have_version_hash response = unchanged | behaviors/taglist.ts: `if (!("version_hash" in response)) {⏎          if (!usable) {` → `if (!("version_hash" in response)) {⏎          if (true) {` | behaviors/taglist_test "empty response keeps cache and hash" |
| Review-less item is never a defaulted 0 | lib/rows.ts: `const reviewScore = summary?.review_score ?? (summary ? 0 : null);` → `const reviewScore = summary?.review_score ?? 0;` | behaviors/select_test "a review-less item is excluded by a score selector" |
| 404 / result 42 is an error, never 0 players | behaviors/players.ts: `if (err instanceof SteamHttpError && err.status === 404) {` → `if (err instanceof SteamHttpError && err.status === 404) {⏎        …` | behaviors/lookups_test "real 404 / result 42 is a no-match error" |
| Scan resume seeds dedupe from earlier pages | behaviors/catalog.ts: `if (item.appid) seen.add(item.appid);` → `if (item.appid) void item;` | behaviors/catalog_test "scan: resume requires matching parameters" |
| Scan does not persist a page that fails validation | behaviors/catalog.ts: `const parsed = QueryPageSchema.parse(raw);` → `const parsed = QueryPageSchema.safeParse(raw).data ?? { metadata: {…` | behaviors/catalog_test "scan: a page that fails validation is not written" |
| Empty page = end of results (scan complete, nothing written) | behaviors/catalog.ts: `reachedEnd = true;⏎              await log.writeLine(`${start}/${to…` → `reachedEnd = false;⏎              await log.writeLine(`${start}/${t…` | behaviors/catalog_test "the captured empty end-of-results page ends the scan without writing a page" |
| Method args are strict (query) | behaviors/catalog.ts: `const QueryArgsSchema = z.strictObject({` → `const QueryArgsSchema = z.object({` | behaviors/catalog_test "query and scan arguments reject unknown keys" |
| Method args are strict (items) | behaviors/items.ts: `const GetArgsSchema = z.strictObject({` → `const GetArgsSchema = z.object({` | behaviors/items_test "get arguments reject unknown keys" |
| Method args are strict (taglist) | behaviors/taglist.ts: `const SyncArgsSchema = z.strictObject({` → `const SyncArgsSchema = z.object({` | behaviors/taglist_test "sync arguments reject unknown keys" |
| count max is 1000 (rejected, not clamped) | behaviors/catalog.ts: `count: z.number().int().min(1).max(1000)` → `count: z.number().int().min(1).max(1001)` | behaviors/catalog_test "count: 1000 is accepted, 1001 is rejected" |
| GetItems chunks at 100 | behaviors/items.ts: `export const GET_ITEMS_CHUNK = 100;` → `export const GET_ITEMS_CHUNK = 101;` | behaviors/items_test "chunk boundary: 100 IDs is one request, 101 is two" |
| sort omitted when null | behaviors/catalog.ts: `if (p.sort !== null) query.sort = p.sort;` → `query.sort = p.sort;` | behaviors/catalog_test "omits sort when null" |
| Taglist hash reused only for the same language | behaviors/taglist.ts: `prev.data.language === g.language &&` → `true &&` | behaviors/taglist_test "a cached table in another language is not offered as unchanged" |
| Short GetItems response is an error | behaviors/items.ts: `if (got.length !== part.length) {` → `if (false) {` | behaviors/items_test "a short response is an error and nothing is written" |
| Non-default language/country sent (catalog) | behaviors/catalog.ts: `const input = buildQueryInput({ ...args, language: g.language, coun…` → `const input = buildQueryInput({ ...args, language: "english", count…` | behaviors/catalog_test "non-default language and country are sent, not hard-coded" |
| Non-default language sent (taglist) | behaviors/taglist.ts: `language: g.language,⏎          have_version_hash` → `language: "english",⏎          have_version_hash` | behaviors/taglist_test "a non-default language is sent and stored" |
| Non-default language/country sent (items) | behaviors/items.ts: `context: { language: context.language, country_code: context.countr…` → `context: { language: "english", country_code: "US" },` | behaviors/items_test "a non-default language and country are sent in the request context" |
| Unrouted request is loud (not retried as transient) | fixtures/helpers.ts: delete `controller.abort(err);⏎` | lib/steam_test "unrouted request fails loudly after exactly 1 call" |
| HTTP 408 is retried | lib/steam.ts: `return status === 408 \|\| status === 429 \|\| status >= 500;` → `return status === 429 \|\| status >= 500;` | lib/steam_test "HTTP 408 is retried" |
| 5xx boundary: 500 retried | lib/steam.ts: `return status === 408 \|\| status === 429 \|\| status >= 500;` → `return status === 408 \|\| status === 429 \|\| status > 500;` | lib/steam_test "5xx boundary: 500 is retried, 499 is not" |
| 5xx boundary: 499 not retried | lib/steam.ts: `return status === 408 \|\| status === 429 \|\| status >= 500;` → `return status === 408 \|\| status === 429 \|\| status >= 499;` | lib/steam_test "5xx boundary: 500 is retried, 499 is not" |
| Retry-After shorter than backoff is ignored | lib/steam.ts: `const delayMs = Math.max(delays[i], result.retryAfterMs ?? 0);` → `const delayMs = result.retryAfterMs ?? delays[i];` | lib/steam_test "429 Retry-After shorter than the backoff does not shorten the wait" |
| Non-retryable status = 1 call | lib/steam.ts: `if (err instanceof SteamHttpError \|\| err instanceof SteamResultEr…` → `if (err instanceof SteamResultError) throw err;` | lib/steam_test "non-retryable status fails on the first attempt" |
| Per-request timeout aborts and is retried | lib/steam.ts: `const signals = [AbortSignal.timeout(timeoutMs)];` → `const signals: AbortSignal[] = [];` | lib/steam_test "a request that exceeds timeoutMs is aborted and retried" |
| Caller abort stops retrying | lib/steam.ts: delete `if (opts.signal?.aborted) throw err;` | lib/steam_test "a caller abort during a request stops retrying" |
| redactUrl truncates long URLs in messages | lib/steam.ts: `return url.length > 200 ? `${url.slice(0, 200)}…` : url;` → `return url;` | lib/steam_test "error messages truncate long URLs" |
| getBytes non-retryable = 1 call | lib/steam.ts: `throw new SteamHttpError(url, res.status, text);` → `return { ok: false, reason: `HTTP ${res.status}` };` | lib/steam_test "getBytes: 404 fails on the first attempt" |
| Tag items (empty asset_url_format) are reported missing | behaviors/media.ts: `} else if (!format) {` → `} else if (false) {` | behaviors/media_test "a tag (empty asset_url_format) and a failed item are reported missing" |
| appdetails success:false is an error | behaviors/details.ts: `if (!entry.success) {` → `if (false) {` | behaviors/lookups_test "real success:false response is an error and nothing is written" |
| Method arguments are strict (details) | behaviors/details.ts: `const GetArgsSchema = z.strictObject({` → `const GetArgsSchema = z.object({` | behaviors/lookups_test "method arguments are strict: a typo'd key is rejected" |
| Method arguments are strict (media) | behaviors/media.ts: `const DownloadArgsSchema = z.strictObject({` → `const DownloadArgsSchema = z.object({` | behaviors/media_test "download: method arguments are strict" |
| Non-default cc is sent to appdetails | behaviors/details.ts: `appids: args.appid,⏎          cc: g.cc,` → `appids: args.appid,⏎          cc: "us",` | behaviors/lookups_test "real captured appdetails stores the raw data block" |
| players: a non-404 HTTP error is rethrown, not reported as result 42 | behaviors/players.ts: `if (err instanceof SteamHttpError && err.status === 404) {` → `if (err instanceof SteamHttpError) {` | behaviors/lookups_test "a non-404 HTTP error (403) is rethrown" |
| A CDN 404 in media is a SteamHttpError, not retried | lib/steam.ts: `throw new SteamHttpError(url, res.status, text);` → `throw new Error(`HTTP ${res.status}`);` | behaviors/media_test "a CDN 404 fails the run instead of writing an empty image" |
| Gate re-checks every row | workflows/workflow-find-op-games.yaml: `.attributes.rows.all(r,` → `.attributes.rows.exists(r,` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| Gate checks sexual | workflows/workflow-find-op-games.yaml: `r.reviewCount < inputs.maxReviews && !r.sexual` → `r.reviewCount < inputs.maxReviews` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| CSV/rows are sorted by sortBy (stable) | behaviors/select.ts: `const sorted = sortRows(kept, args.sortBy);` → `const sorted = [...kept];` | workflows/workflow-find-op-games_test "sorted pct desc then count desc" |
| Scan page count must match the marker | behaviors/select.ts: `if (covered.length !== m.pages) {` → `if (false) {` | behaviors/select_test "marker covering 3 pages with only 2 stored" |
| Only success == 1 items become rows | behaviors/select.ts: `if (item.success !== 1) continue;` → `if (false) continue;` | behaviors/select_test "unsuccessful phantoms are dropped" |
| Rows deduped by (item_type, id) | behaviors/select.ts: `if (seen.has(key)) continue;` → `if (false) continue;` | behaviors/select_test "unsuccessful phantoms are dropped" |
| type_filters schema is strict | lib/args.ts: `export const TypeFiltersSchema = z.strictObject({` → `export const TypeFiltersSchema = z.object({` | lib/args_test "TypeFiltersSchema rejects an unknown key" |
| data_request schema is strict | lib/args.ts: `export const DataRequestSchema = z.strictObject({` → `export const DataRequestSchema = z.object({` | lib/args_test "DataRequestSchema rejects an unknown key" |
| select method args are strict | behaviors/select.ts: `const SelectArgsSchema = z.strictObject({` → `const SelectArgsSchema = z.object({` | behaviors/select_test "select args are strict" |
| select column objects are strict | behaviors/select.ts: `z.strictObject({⏎    field:` → `z.object({⏎    field:` | behaviors/select_test "select args are strict" |
| onError reaches selectRows | behaviors/select.ts: `selectRows(rows, predicate, args.onError)` → `selectRows(rows, predicate)` | behaviors/select_test "onError reaches the selector" |
| Non-boolean selector result is an error | lib/select.ts: `if (typeof result !== "boolean") message` → `if (false) message` | lib/select_test "a non-boolean selector result is an error" |
| Incomplete scan refused without allowPartial | behaviors/select.ts: `if (!m.complete && !allowPartial) {` → `if (false) {` | behaviors/select_test "an incomplete scan is refused unless allowPartial" |
| Absent price is "", not "0.00" | lib/enums.ts: `value === "") return "";` → `value === "") return "0.00";` | lib/rows_test "not purchasable: empty price, not 0.00" |
| RFC 4180 quoting (newlines) | lib/select.ts: `/[",\r\n]/.test(value)` → `/[",]/.test(value)` | lib/select_test "CSV quotes commas, quotes and embedded newlines" |
| Descriptor 4 excluded | workflows/workflow-find-op-games.yaml: `\|\| 4 in contentDescriptorids)` → `\|\| false)` | workflows/workflow-find-op-games_test "content descriptor 3 or 4 dropped" |
| Descriptor 3 excluded | workflows/workflow-find-op-games.yaml: `!(3 in contentDescriptorids \|\|` → `!(false \|\|` | workflows/workflow-find-op-games_test "content descriptor 3 or 4 dropped" |
| Tag names never re-split | lib/rows.ts: `return tagids.map((id) => names[String(id)] ?? String(id));` → `return tagids.flatMap((id) => (names[String(id)] ?? String(id)).spl…` | lib/rows_test "comma names stay whole" |
| Scan pages read in page order | behaviors/select.ts: `.sort((a, b) => a.n - b.n);` → `;` | behaviors/select_test "pages read in order" |
| writeRows false skips the rows resource | behaviors/select.ts: `if (args.writeRows) {` → `if (true) {` | behaviors/select_test "writeRows false" |
| rows-summary distinct-value cutoff is 12 | reports/rows-summary.ts: `if (counts.size > MAX_DISTINCT) {` → `if (counts.size >= MAX_DISTINCT) {` | reports/rows-summary_test "exactly MAX_DISTINCT" |
| rows-summary escapes \| | reports/rows-summary.ts: `value.replaceAll("\|", "\\\|")` → `value` | reports/rows-summary_test "toMarkdown escapes" |
| rows-summary tie order by value | reports/rows-summary.ts: `b.count - a.count \|\| (a.value < b.value ? -1 : a.value > b.value …` → `b.count - a.count` | reports/rows-summary_test "tie-break by value" |
| httpOptions passes ctx.signal to the client | lib/context.ts: `const signals = [ctx.signal, seamSignal]` → `const signals = [seamSignal]` | lib/context_test "aborting ctx.signal stops the run with that reason" |
| A seam signal cannot replace ctx.signal | lib/context.ts: `...injected,⏎    signal: signals.length > 1 ? AbortSignal.any(signa…` → `signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],…` | lib/context_test "aborting ctx.signal stops the run with that reason" |
| httpOptions keeps the seam signal (unrouted stays loud in behaviors) | lib/context.ts: `const signals = [ctx.signal, seamSignal]` → `const signals = [ctx.signal]` | lib/context_test "an unrouted request through a behavior is not retried" |
| Retries are logged as warnings | lib/context.ts: `ctx.logger.warning("Request failed` → `ctx.logger.debug("Request failed` | lib/context_test "a retried request logs the" |
| Retry warning carries reason/attempt/seconds | lib/context.ts: `seconds: delayMs / 1000,` → `seconds: delayMs,` | lib/context_test "onRetry logs a warning with reason, attempt and seconds" |
| defaultSleep rejects when aborted mid-wait | lib/steam.ts: `signal?.addEventListener("abort", onAbort, { once: true });` → `void onAbort;` | lib/steam_test "defaultSleep: an abort mid-wait" |
| defaultSleep rejects at once on an aborted signal | lib/steam.ts: `if (signal?.aborted) return reject(signal.reason);` → `if (false) return reject(signal.reason);` | lib/steam_test "defaultSleep: an already-aborted signal" |
| Backoff wait is cancelled by the caller signal | lib/steam.ts: `defaultSleep(ms, opts.signal)` → `defaultSleep(ms)` | lib/steam_test "callService without an injected sleep" |
| SteamRetryExhaustedError.url is the full URL | lib/steam.ts: `this.attempts = attempts;⏎    this.url = url;` → `this.attempts = attempts;⏎    this.url = redactUrl(url);` | lib/steam_test "error messages truncate long URLs" |
| getBytes honours Retry-After | lib/steam.ts: `const text = await res.text().catch(() => "");⏎      if (isRetryabl…` → `const text = await res.text().catch(() => "");⏎      if (isRetryabl…` | lib/steam_test "getBytes: 429 Retry-After longer than the backoff" |
| Retry-After as an HTTP date | lib/steam.ts: `const at = Date.parse(header);` → `const at = NaN;` | lib/steam_test "429 Retry-After as an HTTP date" |
| Retries exhausted is a typed error | lib/steam.ts: `throw new SteamRetryExhaustedError(url, delays.length + 1, lastReas…` → `throw new Error(lastReason);` | lib/steam_test "backoff count and delays" |
| HTTP 403 is not retried | lib/steam.ts: `return status === 408 \|\| status === 429 \|\| status >= 500;` → `return status === 403 \|\| status === 408 \|\| status === 429 \|\| …` | lib/steam_test "HTTP 400, 403 and 405 are not retried" |
| Negative Retry-After seconds are not a delay | lib/steam.ts: `if (Number.isFinite(secs) && secs >= 0) return secs * 1000;` → `if (Number.isFinite(secs)) return secs * 1000;` | lib/steam_test "parseRetryAfter handles seconds, dates and junk" |
| Per-request timeout aborts and is retried (existing row) | lib/steam.ts: `const signals = [AbortSignal.timeout(timeoutMs)];` → `const signals: AbortSignal[] = [];` | lib/steam_test "a request that exceeds timeoutMs is aborted and retried" |
| players: HTTP 200 with a non-OK result is an error | behaviors/players.ts: `if (response.result !== ERESULT.OK \|\| response.player_count === u…` → `if (response.player_count === undefined) {` | behaviors/lookups_test "HTTP 200 with a non-OK result is an error carrying that result" |
| categories: an empty list is an error | behaviors/categories.ts: delete `if (categories.length === 0) throw new Error("GetStoreCategories re…` | behaviors/lookups_test "an empty category list is an error and nothing is written" |
| categories: language is sent | behaviors/categories.ts: `{ language: g.language },` → `{ language: "english" },` | behaviors/lookups_test "real captured list → 72 entries keyed by id" |
| players: a non-JSON 404 still gives result 42 | behaviors/players.ts: `typeof result === "number" ? result : ERESULT.NO_MATCH,` → `typeof result === "number" ? result : 0,` | behaviors/lookups_test "a 404 with a non-JSON body is still a no-match error" |
| players: result 1 without player_count is an error (pins a guess) | behaviors/players.ts: `\|\| response.player_count === undefined) {` → `) {` | behaviors/lookups_test "result 1, no player_count is an error (pins a guess)" |
| details: no entry for the requested appid is an error | behaviors/details.ts: `if (!entry) throw new Error(`appdetails response has no entry for a…` → `if (!entry) return { dataHandles: [] };` | behaviors/lookups_test "a response with no entry for the requested appid is an error" |
| Non-default l is sent to appdetails | behaviors/details.ts: `l: g.l,⏎          filters: args.filters?.join(","),` → `l: "english",⏎          filters: args.filters?.join(","),` | behaviors/lookups_test "real captured appdetails stores the raw data block" |
| media: an empty-string filename is reported missing | behaviors/media.ts: `} else if (typeof filename !== "string" \|\| filename === "") {` → `} else if (typeof filename !== "string") {` | behaviors/media_test "download: an empty-string filename is reported missing" |
| media: a failed item (success != 1) is reported missing | behaviors/media.ts: `if (item.success !== 1) {` → `if (false) {` | behaviors/media_test "a tag (empty asset_url_format) and a failed item are reported missing" |
| Method arguments are strict (players) | behaviors/players.ts: `const GetArgsSchema = z.strictObject({` → `const GetArgsSchema = z.object({` | behaviors/lookups_test "method arguments are strict: a typo'd key is rejected" |
| Method arguments are strict (categories) | behaviors/categories.ts: `arguments: z.strictObject({}),` → `arguments: z.object({}),` | behaviors/lookups_test "method arguments are strict: a typo'd key is rejected" |
| media: a URL format without ${FILENAME} is an error | behaviors/media.ts: `if (!format.includes("${FILENAME}")) throw` → `if (false) throw` | behaviors/media_test "assetUrl replaces ${FILENAME} and keeps the cache-busting query" |
| media: missing entries carry their own requested ID | behaviors/media.ts: `const id = args.ids[i] as Record<string, number>;` → `const id = args.ids[0] as Record<string, number>;` | behaviors/media_test "a tag (empty asset_url_format) and a failed item are reported missing" |
| media: language/country are sent as GetItems context | behaviors/media.ts: `{ include_assets: true }, g, http);` → `{ include_assets: true }, { language: "english", countryCode: "US" …` | behaviors/media_test "non-default language and country are sent as the GetItems context" |
| players: the requested appid is sent | behaviors/players.ts: `appid: args.appid,⏎        });` → `appid: 570,⏎        });` | behaviors/lookups_test "real 404 / result 42 is a no-match error" |
| categories: an absent type is stored as null | behaviors/categories.ts: `type: c.type ?? null,` → `type: c.type ?? 0,` | behaviors/lookups_test "a category without `type` stores type null" |
| Scan sends released_only filter | behaviors/catalog.ts: `releasedOnly: args.releasedOnly,⏎          dataRequest` → `releasedOnly: false,⏎          dataRequest` | behaviors/catalog_test "scan: pages until the reported total" |
| Scan sends type_filters | behaviors/catalog.ts: `start, typeFilters: args.typeFilters })` → `start, typeFilters: undefined })` | behaviors/catalog_test "scan: pages until the reported total" |
| Scan uses the baseUrl override | behaviors/catalog.ts: `callService(g.baseUrl ?? API_BASE, QUERY_PATH, input, http)` → `callService(API_BASE, QUERY_PATH, input, http)` | behaviors/catalog_test "scan: pages until the reported total" |
| Query uses the baseUrl override | behaviors/catalog.ts: `callService(g.baseUrl ?? API_BASE, QUERY_PATH, input, httpOptions(a…` → `callService(API_BASE, QUERY_PATH, input, httpOptions(args, ctx))` | behaviors/catalog_test "query: real captured page is parsed and stored as returned" |
| Query does not store a malformed response | behaviors/catalog.ts: `const page = QueryPageSchema.parse(raw);` → `const page = raw as any;` | behaviors/catalog_test "query: a malformed response is a ZodError" |
| Query instance is named by start | behaviors/catalog.ts: ``query-${args.start}`` → ``query-0`` | behaviors/catalog_test "query: the instance name and request carry the start offset" |
| Scan resume refuses a missing earlier page | behaviors/catalog.ts: `if (!stored) throw` → `if (!stored) continue; if (false) throw` | behaviors/catalog_test "scan: resume with an earlier page missing is refused" |
| Scan resume refuses a page past the previous scan | behaviors/catalog.ts: `if (prev.pages < args.fromPage) {` → `if (false) {` | behaviors/catalog_test "scan: resume past the previous scan's last page is refused" |
| Scan resume refuses different parameters | behaviors/catalog.ts: `if (prev.paramsHash !== paramsHash) {` → `if (false) {` | behaviors/catalog_test "scan: resume requires matching parameters" |
| Scan params hash covers typeFilters | behaviors/catalog.ts: `typeFilters: args.typeFilters ?? null,` → `typeFilters: null,` | behaviors/catalog_test "scan: resume with different typeFilters or dropComingSoon is refused" |
| Scan params hash covers dropComingSoon | behaviors/catalog.ts: `dropComingSoon: args.dropComingSoon,⏎          language` → `dropComingSoon: true,⏎          language` | behaviors/catalog_test "scan: resume with different typeFilters or dropComingSoon is refused" |
| dropComingSoon false keeps coming-soon items | behaviors/catalog.ts: `else if (dropComingSoon && item.is_coming_soon)` → `else if (item.is_coming_soon)` | behaviors/catalog_test "scan: dropComingSoon false keeps coming-soon items" |
| Scan drops appid 0 as noAppid | behaviors/catalog.ts: `item.appid === undefined \|\| item.appid === 0` → `item.appid === undefined` | behaviors/catalog_test "scan: successful items without an appid or with appid 0" |
| Scan drops success != 1 items | behaviors/catalog.ts: `if (item.success !== 1) dropped.unsuccessful++;` → `if (false) dropped.unsuccessful++;` | behaviors/catalog_test "scan: successful items without an appid or with appid 0" |
| Scan resume keeps startedAt | behaviors/catalog.ts: `startedAt: args.fromPage > 0 && prev ? prev.startedAt : now(),` → `startedAt: now(),` | behaviors/catalog_test "scan: resume keeps the original startedAt" |
| Scan delay honours cancellation | behaviors/catalog.ts: `defaultSleep(ms, ctx.signal)` → `defaultSleep(ms)` | behaviors/catalog_test "scan: cancelling during the between-page delay" |
| Method args are strict (scan) | behaviors/catalog.ts: `const ScanArgsSchema = z.strictObject({` → `const ScanArgsSchema = z.object({` | behaviors/catalog_test "query and scan arguments reject unknown keys" |
| Scan default data_request | behaviors/catalog.ts: `dataRequest: DataRequestSchema.default(SCAN_DEFAULT_DATA_REQUEST)` → `dataRequest: DataRequestSchema.default({})` | behaviors/catalog_test "scan arguments default to the stable sort" |
| Non-default language/country sent (scan) | behaviors/catalog.ts: `language: g.language,⏎          countryCode: g.countryCode,⏎        };` → `language: "english",⏎          countryCode: "US",⏎        };` | behaviors/catalog_test "non-default language and country are sent, not hard-coded" |
| Completed scan deletes stale pages | behaviors/catalog.ts: `for (let n = page; n < meta.highWater; n++) {` → `for (let n = page; n < page; n++) {` | behaviors/catalog_test "scan: a completed shorter scan deletes stale pages" |
| review_score is capped at 9 | lib/schemas.ts: `review_score: z.number().int().min(0).max(9).optional(),` → `review_score: z.number().int().min(0).max(10).optional(),` | behaviors/catalog_test "scan: an item with review_score above 9 fails validation" |
| Taglist unchanged answer must be exactly {} | lib/schemas.ts: `z.strictObject({}),⏎]);` → `z.object({}),⏎]);` | behaviors/taglist_test "a tag list without version_hash is a ZodError" |
| Taglist force skips the cached hash | behaviors/taglist.ts: `&& !args.force ? prev.data` → `? prev.data` | behaviors/taglist_test "force skips the cached hash" |
| Taglist uses the baseUrl override | behaviors/taglist.ts: `buildQueryUrl(g.baseUrl ?? API_BASE,` → `buildQueryUrl(API_BASE,` | behaviors/taglist_test "sync: real captured tag list is stored" |
| Items warns on success != 1 | behaviors/items.ts: `if (failed > 0) {` → `if (false) {` | behaviors/items_test "get: all five ID kinds against the real captured response" |
| Items stores the requested ids | behaviors/items.ts: `ids: args.ids,⏎          dataRequest: args.dataRequest,` → `ids: [],⏎          dataRequest: args.dataRequest,` | behaviors/items_test "get: all five ID kinds against the real captured response" |
| Items stores the dataRequest used | behaviors/items.ts: `dataRequest: args.dataRequest,⏎          store_items` → `dataRequest: {},⏎          store_items` | behaviors/items_test "get: all five ID kinds against the real captured response" |
| Items uses the baseUrl override | behaviors/items.ts: `fetchItems(g.baseUrl ?? API_BASE,` → `fetchItems(API_BASE,` | behaviors/items_test "get: all five ID kinds against the real captured response" |
| Dates are UTC, not local time | lib/enums.ts: `return new Date(seconds * 1000).toISOString().slice(0, 10);` → `{ const d = new Date(seconds * 1000); return `${d.getFullYear()}-${…` | lib/enums_test "unixToUtcDate converts in UTC" |
| parseCents rejects a non-integer price | lib/enums.ts: `if (!Number.isInteger(n)) throw` → `if (false) throw` | lib/enums_test "parseCents parses 64-bit-as-string prices" |
| Default CSV projection is every field of the first row | lib/select.ts: `columns ?? (rows[0] ? Object.keys(rows[0]) : [])` → `columns ?? []` | behaviors/select_test "no columns: the CSV has every row field" |
| Default projection (lib) | lib/select.ts: `columns ?? (rows[0] ? Object.keys(rows[0]) : [])` → `columns ?? []` | lib/select_test "project: without columns" |
| sortRows compares strings | lib/select.ts: `return sa < sb ? -1 : sa > sb ? 1 : 0;` → `return 0;` | lib/select_test "sortRows: strings ascending" |
| sortRows orders booleans false < true (via string compare) | lib/select.ts: `return sa < sb ? -1 : sa > sb ? 1 : 0;` → `return sa < sb ? 1 : sa > sb ? -1 : 0;` | lib/select_test "sortRows: booleans sort" |
| sortRows: nulls last ascending too | lib/select.ts: `return aNull ? 1 : -1;` → `return (aNull ? 1 : -1) * (dir === "desc" ? 1 : -1);` | lib/select_test "sortRows: nulls sort last in ascending" |
| sortRows rejects an unknown field | lib/select.ts: `if (!(field in rows[0])) throw` → `if (false) throw` | lib/select_test "sortRows: stable multi-key" |
| project rejects an unknown column | lib/select.ts: `if (!(s.field in rows[0])) throw` → `if (false) throw` | lib/select_test "project: header overrides" |
| Tag group name collision refused | lib/select.ts: `if (group in row \|\| namesField in row) {` → `if (false) {` | lib/select_test "applyTagGroups adds a boolean" |
| Tag group <name>Tags collision refused | lib/select.ts: `if (group in row \|\| namesField in row) {` → `if (group in row) {` | lib/select_test "applyTagGroups adds a boolean" |
| RFC 4180 quoting (lone CR) | lib/select.ts: `/[",\r\n]/.test(value)` → `/[",\n]/.test(value)` | lib/select_test "CSV quotes commas" |
| Rows deduped by (item_type, id), not id alone | behaviors/select.ts: `const key = `${item.item_type ?? 0}:${item.id ?? item.appid}`;` → `const key = `${item.id ?? item.appid}`;` | behaviors/select_test "dedupe key is (item_type, id)" |
| rows resource written under the name argument | behaviors/select.ts: `ctx.writeResource("rows", args.name,` → `ctx.writeResource("rows", `${args.name}-rows`,` | behaviors/select_test "no selector: every successful item" |
| select writes the instance the gate reads | behaviors/select.ts: `ctx.writeResource("rows", args.name,` → `ctx.writeResource("rows", `${args.name}-rows`,` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| Item records read in name order | behaviors/select.ts: `.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));` → `;` | behaviors/select_test "items source: unsuccessful phantoms" |
| No selector recorded as null | behaviors/select.ts: `selector: args.selector ?? null,` → `selector: args.selector ?? "",` | behaviors/select_test "no selector: every successful item" |
| tagGroups echoed in the rows resource | behaviors/select.ts: `tagGroups: args.tagGroups,` → `tagGroups: {},` | behaviors/select_test "tag groups add boolean" |
| Scan pages need a scan-meta marker | behaviors/select.ts: `if (!meta) throw` → `if (false) throw` | behaviors/select_test "pages without a scan-meta marker" |
| Only pages the marker covers are read | behaviors/select.ts: `.filter((p) => Number.isInteger(p.n) && p.n < m.pages)` → `.filter((p) => Number.isInteger(p.n))` | behaviors/select_test "an incomplete scan is refused unless allowPartial" |
| scanned counts every row before selection | behaviors/select.ts: `scanned: rows.length,` → `scanned: sorted.length,` | behaviors/select_test "selector is applied per row" |
| Incomplete scan read is warned | behaviors/select.ts: `if (!complete) {` → `if (false) {` | behaviors/select_test "an incomplete scan is refused unless allowPartial" |
| Missing taglist data is an error | behaviors/select.ts: `if (!rec) throw` → `if (false) throw` | behaviors/select_test "a missing taglist or catalog" |
| Catalog with no stored data is an error | behaviors/select.ts: `if (records.length === 0) throw` → `if (false) throw` | behaviors/select_test "a missing taglist or catalog" |
| Source with no page/query/items data is an error | behaviors/select.ts: `if (lists.length === 0) throw` → `if (false) throw` | behaviors/select_test "no page, query or items data" |
| Selector syntax errors fail the run | behaviors/select.ts: `const fn = ctx.createCelEnvironment().parse(args.selector);` → `const fn = (() => { try { return ctx.createCelEnvironment().parse(a…` | behaviors/select_test "a malformed selector fails the run" |
| No review summary: reviewCount null | lib/rows.ts: `reviewCount: summary ? summary.review_count ?? 0 : null,` → `reviewCount: summary?.review_count ?? 0,` | lib/rows_test "absent review summary is null" |
| No review summary: percentPositive null | lib/rows.ts: `percentPositive: summary ? summary.percent_positive ?? 0 : null,` → `percentPositive: summary?.percent_positive ?? 0,` | lib/rows_test "absent review summary is null" |
| isFree read from is_free | lib/rows.ts: `const isFree = item.is_free === true;` → `const isFree = false;` | lib/rows_test "free game" |
| rows-summary reads the handle's version | reports/rows-summary.ts: `handle.version,` → `undefined,` | reports/rows-summary_test "report reads the rows resource" |
| rows-summary: no content is an error | reports/rows-summary.ts: `if (!raw) throw` → `if (false) throw` | reports/rows-summary_test "a rows handle with no content" |
| rows-summary: no rows array is an error | reports/rows-summary.ts: `if (!Array.isArray(data.rows)) throw` → `if (false) throw` | reports/rows-summary_test "a rows handle with no content" |
| Gate requires non-empty output | workflows/workflow-find-op-games.yaml: `.attributes.count > 0` → `.attributes.count >= 0` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| Gate checks the count matches the rows | workflows/workflow-find-op-games.yaml: `== data.latest("steamstats-select", "overwhelmingly-positive").attr…` → `== size(data.latest("steamstats-select", "overwhelmingly-positive")…` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| Gate checks score 9 | workflows/workflow-find-op-games.yaml: `r.reviewScore == 9 &&` → `r.reviewScore >= 8 &&` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| Gate's reviewCount bound is exclusive | workflows/workflow-find-op-games.yaml: `r.reviewCount < inputs.maxReviews` → `r.reviewCount <= inputs.maxReviews` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| Gate checks descriptor 3 | workflows/workflow-find-op-games.yaml: `!(3 in r.contentDescriptorids \|\|` → `!(false \|\|` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| Gate checks descriptor 4 | workflows/workflow-find-op-games.yaml: `\|\| 4 in r.contentDescriptorids)` → `\|\| false)` | workflows/workflow-find-op-games_test "gate re-checks every row" |
| swamp-merged global args are accepted by strict method schemas | lib/args.ts: `const known = new Set([...Object.keys(schema.shape), ...globalKeys]);` → `const known = new Set([...Object.keys(schema.shape)]);` | behaviors/swamp_args_test "swamp args: @aaddrick/steam-store/catalog.query accepts" |
| Method typos still rejected after the global-args wrapper | lib/args.ts: `if (extra.length > 0) ctx.issues.push(` → `if (false) ctx.issues.push(` | behaviors/swamp_args_test "swamp args: @aaddrick/steam-store/catalog.query accepts" |
| Live drift: a missing required field fails | live/drift.ts: `if (!got.has(path)) failures.push(`missing required field` → `if (!got.has(path)) warnings.push(`missing required field` | live/drift_test "drift: a required field that disappears fails" |

Add a row whenever a rule is added; a rule without a killing test is not guarded.
