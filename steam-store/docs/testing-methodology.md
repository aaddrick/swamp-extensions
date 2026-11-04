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
first, requires it to fail, then restores the file. A `from` string
that matches zero or several times fails the run, so a row can't silently
mutate the wrong spot. Last run: **64/64 killed**
(2026-11-03).

| Guarded rule | Mutation | Test that reds |
|---|---|---|
| Selector is applied per row | select.ts: `if (!predicate) return { kept: [...rows], errors: [] };` → `if (true) return { kept: [...rows], errors: [] };` | select_test "applies the selector: rows that do not match are dropped" |
| maxReviews is exclusive | workflow-find-op-games.yaml: `reviewCount < ${{ inputs.maxReviews }} && !sexual` → `reviewCount <= ${{ inputs.maxReviews }} && !sexual` | workflow-find-op-games_test "reviewCount 2000 dropped, 1999 kept: maxReviews is exclusive" |
| Row exposes reviewScore (not recomputed from percent) | rows.ts: `const reviewScore = summary?.review_score ?? (summary ? 0 : null);` → `const reviewScore = summary ? ((summary.percent_positive ?? 0) >= 9…` | workflow-find-op-games_test "95% @ 400 reviews is dropped (score 8), so selection is score-based" |
| Tag groups match tagids | workflow-find-op-games.yaml: `sexual: [12095, 9130]` → `sexual: [12096, 9130]` | workflow-find-op-games_test "Nudity-only row kept, Sexual Content dropped" |
| Gate step exists and gates | workflow-find-op-games.yaml: `type: assert⏎` → `type: behavior⏎` | workflow-find-op-games_test "gate present and last" |
| Criteria live in the workflow, not code | workflow-find-op-games.yaml: `reviewScore == 9 && reviewCount < ${{ inputs.maxReviews }}` → `percentPositive >= 95 && reviewCount < ${{ inputs.maxReviews }}` | workflow-find-op-games_test "criteria live in the workflow: its selector keeps exactly the near-miss keepers" |
| Retry actually retries | steam.ts: `[10_000, 20_000, 30_000, 40_000, 50_000]` → `[10_000, 20_000, 30_000, 40_000]` | steam_test "backoff count and delays" |
| Empty have_version_hash response = unchanged | taglist.ts: `if (!("version_hash" in response)) {⏎          if (!usable) {` → `if (!("version_hash" in response)) {⏎          if (true) {` | taglist_test "empty response keeps cache and hash" |
| Review-less item is never a defaulted 0 | rows.ts: `const reviewScore = summary?.review_score ?? (summary ? 0 : null);` → `const reviewScore = summary?.review_score ?? 0;` | select_test "a review-less item is excluded by a score selector" |
| 404 / result 42 is an error, never 0 players | players.ts: `if (err instanceof SteamHttpError && err.status === 404) {` → `if (err instanceof SteamHttpError && err.status === 404) {⏎        …` | lookups_test "real 404 / result 42 is a no-match error" |
| Scan resume seeds dedupe from earlier pages | catalog.ts: `if (item.appid) seen.add(item.appid);` → `if (item.appid) void item;` | catalog_test "scan: resume requires matching parameters" |
| Scan does not persist a page that fails validation | catalog.ts: `const parsed = QueryPageSchema.parse(raw);` → `const parsed = QueryPageSchema.safeParse(raw).data ?? { metadata: {…` | catalog_test "scan: a page that fails validation is not written" |
| Empty page = end of results (scan complete, nothing written) | catalog.ts: `reachedEnd = true;⏎              await log.writeLine(`${start}/${to…` → `reachedEnd = false;⏎              await log.writeLine(`${start}/${t…` | catalog_test "the captured empty end-of-results page ends the scan without writing a page" |
| Method args are strict (query) | catalog.ts: `const QueryArgsSchema = z.strictObject({` → `const QueryArgsSchema = z.object({` | catalog_test "query and scan arguments reject unknown keys" |
| Method args are strict (items) | items.ts: `const GetArgsSchema = z.strictObject({` → `const GetArgsSchema = z.object({` | items_test "get arguments reject unknown keys" |
| Method args are strict (taglist) | taglist.ts: `const SyncArgsSchema = z.strictObject({` → `const SyncArgsSchema = z.object({` | taglist_test "sync arguments reject unknown keys" |
| count max is 1000 (rejected, not clamped) | catalog.ts: `count: z.number().int().min(1).max(1000)` → `count: z.number().int().min(1).max(1001)` | catalog_test "count: 1000 is accepted, 1001 is rejected" |
| GetItems chunks at 100 | items.ts: `export const GET_ITEMS_CHUNK = 100;` → `export const GET_ITEMS_CHUNK = 101;` | items_test "chunk boundary: 100 IDs is one request, 101 is two" |
| sort omitted when null | catalog.ts: `if (p.sort !== null) query.sort = p.sort;` → `query.sort = p.sort;` | catalog_test "omits sort when null" |
| Taglist hash reused only for the same language | taglist.ts: `prev.data.language === g.language &&` → `true &&` | taglist_test "a cached table in another language is not offered as unchanged" |
| Short GetItems response is an error | items.ts: `if (got.length !== part.length) {` → `if (false) {` | items_test "a short response is an error and nothing is written" |
| Non-default language/country sent (catalog) | catalog.ts: `const input = buildQueryInput({ ...args, language: g.language, coun…` → `const input = buildQueryInput({ ...args, language: "english", count…` | catalog_test "non-default language and country are sent, not hard-coded" |
| Non-default language sent (taglist) | taglist.ts: `language: g.language,⏎          have_version_hash` → `language: "english",⏎          have_version_hash` | taglist_test "a non-default language is sent and stored" |
| Non-default language/country sent (items) | items.ts: `context: { language: context.language, country_code: context.countr…` → `context: { language: "english", country_code: "US" },` | items_test "a non-default language and country are sent in the request context" |
| Unrouted request is loud (not retried as transient) | helpers.ts: delete `controller.abort(err);⏎` | steam_test "unrouted request fails loudly after exactly 1 call" |
| HTTP 408 is retried | steam.ts: `return status === 408 \|\| status === 429 \|\| status >= 500;` → `return status === 429 \|\| status >= 500;` | steam_test "HTTP 408 is retried" |
| 5xx boundary: 500 retried | steam.ts: `return status === 408 \|\| status === 429 \|\| status >= 500;` → `return status === 408 \|\| status === 429 \|\| status > 500;` | steam_test "5xx boundary: 500 is retried, 499 is not" |
| 5xx boundary: 499 not retried | steam.ts: `return status === 408 \|\| status === 429 \|\| status >= 500;` → `return status === 408 \|\| status === 429 \|\| status >= 499;` | steam_test "5xx boundary: 500 is retried, 499 is not" |
| Retry-After shorter than backoff is ignored | steam.ts: `const delayMs = Math.max(delays[i], result.retryAfterMs ?? 0);` → `const delayMs = result.retryAfterMs ?? delays[i];` | steam_test "429 Retry-After shorter than the backoff does not shorten the wait" |
| Non-retryable status = 1 call | steam.ts: `if (err instanceof SteamHttpError \|\| err instanceof SteamResultEr…` → `if (err instanceof SteamResultError) throw err;` | steam_test "non-retryable status fails on the first attempt" |
| Per-request timeout aborts and is retried | steam.ts: `const signals = [AbortSignal.timeout(timeoutMs)];` → `const signals: AbortSignal[] = [];` | steam_test "a request that exceeds timeoutMs is aborted and retried" |
| Caller abort stops retrying | steam.ts: delete `if (opts.signal?.aborted) throw err;` | steam_test "a caller abort during a request stops retrying" |
| redactUrl truncates long URLs in messages | steam.ts: `return url.length > 200 ? `${url.slice(0, 200)}…` : url;` → `return url;` | steam_test "error messages truncate long URLs" |
| getBytes non-retryable = 1 call | steam.ts: `throw new SteamHttpError(url, res.status, text);` → `return { ok: false, reason: `HTTP ${res.status}` };` | steam_test "getBytes: 404 fails on the first attempt" |
| Tag items (empty asset_url_format) are reported missing | media.ts: `} else if (!format) {` → `} else if (false) {` | media_test "a tag (empty asset_url_format) and a failed item are reported missing" |
| appdetails success:false is an error | details.ts: `if (!entry.success) {` → `if (false) {` | lookups_test "real success:false response is an error and nothing is written" |
| Method arguments are strict (details) | details.ts: `const GetArgsSchema = z.strictObject({` → `const GetArgsSchema = z.object({` | lookups_test "method arguments are strict: a typo'd key is rejected" |
| Method arguments are strict (media) | media.ts: `const DownloadArgsSchema = z.strictObject({` → `const DownloadArgsSchema = z.object({` | media_test "download: method arguments are strict" |
| Non-default cc is sent to appdetails | details.ts: `appids: args.appid,⏎          cc: g.cc,` → `appids: args.appid,⏎          cc: "us",` | lookups_test "real captured appdetails stores the raw data block" |
| players: a non-404 HTTP error is rethrown, not reported as result 42 | players.ts: `if (err instanceof SteamHttpError && err.status === 404) {` → `if (err instanceof SteamHttpError) {` | lookups_test "a non-404 HTTP error (403) is rethrown" |
| A CDN 404 in media is a SteamHttpError, not retried | steam.ts: `throw new SteamHttpError(url, res.status, text);` → `throw new Error(`HTTP ${res.status}`);` | media_test "a CDN 404 fails the run instead of writing an empty image" |
| Gate re-checks every row | workflow-find-op-games.yaml: `.attributes.rows.all(r,` → `.attributes.rows.exists(r,` | workflow-find-op-games_test "gate re-checks every row" |
| Gate checks sexual | workflow-find-op-games.yaml: `r.reviewCount < inputs.maxReviews && !r.sexual` → `r.reviewCount < inputs.maxReviews` | workflow-find-op-games_test "gate re-checks every row" |
| CSV/rows are sorted by sortBy (stable) | select.ts: `const sorted = sortRows(kept, args.sortBy);` → `const sorted = [...kept];` | workflow-find-op-games_test "sorted pct desc then count desc" |
| Scan page count must match the marker | select.ts: `if (covered.length !== m.pages) {` → `if (false) {` | select_test "marker covering 3 pages with only 2 stored" |
| Only success == 1 items become rows | select.ts: `if (item.success !== 1) continue;` → `if (false) continue;` | select_test "unsuccessful phantoms are dropped" |
| Rows deduped by (item_type, id) | select.ts: `if (seen.has(key)) continue;` → `if (false) continue;` | select_test "unsuccessful phantoms are dropped" |
| type_filters schema is strict | args.ts: `export const TypeFiltersSchema = z.strictObject({` → `export const TypeFiltersSchema = z.object({` | args_test "TypeFiltersSchema rejects an unknown key" |
| data_request schema is strict | args.ts: `export const DataRequestSchema = z.strictObject({` → `export const DataRequestSchema = z.object({` | args_test "DataRequestSchema rejects an unknown key" |
| select method args are strict | select.ts: `const SelectArgsSchema = z.strictObject({` → `const SelectArgsSchema = z.object({` | select_test "select args are strict" |
| select column objects are strict | select.ts: `z.strictObject({⏎    field:` → `z.object({⏎    field:` | select_test "select args are strict" |
| onError reaches selectRows | select.ts: `selectRows(rows, predicate, args.onError)` → `selectRows(rows, predicate)` | select_test "onError reaches the selector" |
| Non-boolean selector result is an error | select.ts: `if (typeof result !== "boolean") message` → `if (false) message` | select_test "a non-boolean selector result is an error" |
| Incomplete scan refused without allowPartial | select.ts: `if (!m.complete && !allowPartial) {` → `if (false) {` | select_test "an incomplete scan is refused unless allowPartial" |
| Absent price is "", not "0.00" | enums.ts: `value === "") return "";` → `value === "") return "0.00";` | rows_test "not purchasable: empty price, not 0.00" |
| RFC 4180 quoting (newlines) | select.ts: `/[",\r\n]/.test(value)` → `/[",]/.test(value)` | select_test "CSV quotes commas, quotes and embedded newlines" |
| Descriptor 4 excluded | workflow-find-op-games.yaml: `\|\| 4 in contentDescriptorids)` → `\|\| false)` | workflow-find-op-games_test "content descriptor 3 or 4 dropped" |
| Descriptor 3 excluded | workflow-find-op-games.yaml: `!(3 in contentDescriptorids \|\|` → `!(false \|\|` | workflow-find-op-games_test "content descriptor 3 or 4 dropped" |
| Tag names never re-split | rows.ts: `return tagids.map((id) => names[String(id)] ?? String(id));` → `return tagids.flatMap((id) => (names[String(id)] ?? String(id)).spl…` | rows_test "comma names stay whole" |
| Scan pages read in page order | select.ts: `.sort((a, b) => a.n - b.n);` → `;` | select_test "pages read in order" |
| writeRows false skips the rows resource | select.ts: `if (args.writeRows) {` → `if (true) {` | select_test "writeRows false" |
| rows-summary distinct-value cutoff is 12 | rows-summary.ts: `if (counts.size > MAX_DISTINCT) {` → `if (counts.size >= MAX_DISTINCT) {` | rows-summary_test "exactly MAX_DISTINCT" |
| rows-summary escapes \| | rows-summary.ts: `value.replaceAll("\|", "\\\|")` → `value` | rows-summary_test "toMarkdown escapes" |
| rows-summary tie order by value | rows-summary.ts: `b.count - a.count \|\| (a.value < b.value ? -1 : a.value > b.value …` → `b.count - a.count` | rows-summary_test "tie-break by value" |

Add a row whenever a rule is added; a rule without a killing test is not guarded.
