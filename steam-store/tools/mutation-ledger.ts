/**
 * Reproduce the mutation ledger in docs/testing-methodology.md.
 *
 * For each row: apply a one-line mutation, run the named test, and require it
 * to FAIL. The original file is restored afterwards on every path. Exits
 * non-zero if any mutation survives (its test stays green) or does not apply.
 *
 * Run: ~/.swamp/deno/deno run --allow-read=. --allow-write=. --allow-run tools/mutation-ledger.ts
 *
 * @module
 */

interface Mutation {
  rule: string;
  file: string;
  from: string;
  to: string;
  test: string;
  testFile: string;
}

const DENO = Deno.execPath();

export const LEDGER: Mutation[] = [
  {
    rule: "Selector is applied per row",
    file: "extensions/lib/select.ts",
    from: "if (!predicate) return { kept: [...rows], errors: [] };",
    to: "if (true) return { kept: [...rows], errors: [] };",
    test: "applies the selector: rows that do not match are dropped",
    testFile: "extensions/lib/select_test.ts",
  },
  {
    rule: "maxReviews is exclusive",
    file: "workflows/workflow-find-op-games.yaml",
    from: "reviewCount < ${{ inputs.maxReviews }} && !sexual",
    to: "reviewCount <= ${{ inputs.maxReviews }} && !sexual",
    test: "reviewCount 2000 dropped, 1999 kept: maxReviews is exclusive",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Row exposes reviewScore (not recomputed from percent)",
    file: "extensions/lib/rows.ts",
    from: "const reviewScore = summary?.review_score ?? (summary ? 0 : null);",
    to: "const reviewScore = summary ? ((summary.percent_positive ?? 0) >= 95 ? 9 : 8) : null;",
    test: "95% @ 400 reviews is dropped (score 8), so selection is score-based",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Tag groups match tagids",
    file: "workflows/workflow-find-op-games.yaml",
    from: "sexual: [12095, 9130]",
    to: "sexual: [12096, 9130]",
    test: "Nudity-only row kept, Sexual Content dropped",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Gate step exists and gates",
    file: "workflows/workflow-find-op-games.yaml",
    from: "          type: assert\n",
    to: "          type: behavior\n",
    test: "gate present and last",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Criteria live in the workflow, not code",
    file: "workflows/workflow-find-op-games.yaml",
    from: "reviewScore == 9 && reviewCount < ${{ inputs.maxReviews }}",
    to: "percentPositive >= 95 && reviewCount < ${{ inputs.maxReviews }}",
    test: "criteria live in the workflow: its selector keeps exactly the near-miss keepers",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Retry actually retries",
    file: "extensions/lib/steam.ts",
    from: "[10_000, 20_000, 30_000, 40_000, 50_000]",
    to: "[10_000, 20_000, 30_000, 40_000]",
    test: "backoff count and delays",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "Empty have_version_hash response = unchanged",
    file: "extensions/behaviors/steam-store/taglist.ts",
    from: 'if (!("version_hash" in response)) {\n          if (!usable) {',
    to: 'if (!("version_hash" in response)) {\n          if (true) {',
    test: "empty response keeps cache and hash",
    testFile: "extensions/behaviors/steam-store/taglist_test.ts",
  },
  {
    rule: "Review-less item is never a defaulted 0",
    file: "extensions/lib/rows.ts",
    from: "const reviewScore = summary?.review_score ?? (summary ? 0 : null);",
    to: "const reviewScore = summary?.review_score ?? 0;",
    test: "a review-less item is excluded by a score selector",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "404 / result 42 is an error, never 0 players",
    file: "extensions/behaviors/steam-store/players.ts",
    from: "if (err instanceof SteamHttpError && err.status === 404) {",
    to: "if (err instanceof SteamHttpError && err.status === 404) {\n            return { dataHandles: [] };",
    test: "real 404 / result 42 is a no-match error",
    testFile: "extensions/behaviors/steam-store/lookups_test.ts",
  },
  {
    rule: "Scan resume seeds dedupe from earlier pages",
    file: "extensions/behaviors/steam-store/catalog.ts",
    from: "if (item.appid) seen.add(item.appid);",
    to: "if (item.appid) void item;",
    test: "scan: resume requires matching parameters",
    testFile: "extensions/behaviors/steam-store/catalog_test.ts",
  },
  {
    rule: "Scan does not persist a page that fails validation",
    file: "extensions/behaviors/steam-store/catalog.ts",
    from: "const parsed = QueryPageSchema.parse(raw);",
    to: "const parsed = QueryPageSchema.safeParse(raw).data ?? { metadata: { total_matching_records: 0 } };",
    test: "scan: a page that fails validation is not written",
    testFile: "extensions/behaviors/steam-store/catalog_test.ts",
  },
  {
    rule: "Empty page = end of results (scan complete, nothing written)",
    file: "extensions/behaviors/steam-store/catalog.ts",
    from: "reachedEnd = true;\n              await log.writeLine(`${start}/${total} empty page",
    to: "reachedEnd = false;\n              await log.writeLine(`${start}/${total} empty page",
    test: "the captured empty end-of-results page ends the scan without writing a page",
    testFile: "extensions/behaviors/steam-store/catalog_test.ts",
  },
  {
    rule: "Method args are strict (query)",
    file: "extensions/behaviors/steam-store/catalog.ts",
    from: "const QueryArgsSchema = z.strictObject({",
    to: "const QueryArgsSchema = z.object({",
    test: "query and scan arguments reject unknown keys",
    testFile: "extensions/behaviors/steam-store/catalog_test.ts",
  },
  {
    rule: "Method args are strict (items)",
    file: "extensions/behaviors/steam-store/items.ts",
    from: "const GetArgsSchema = z.strictObject({",
    to: "const GetArgsSchema = z.object({",
    test: "get arguments reject unknown keys",
    testFile: "extensions/behaviors/steam-store/items_test.ts",
  },
  {
    rule: "Method args are strict (taglist)",
    file: "extensions/behaviors/steam-store/taglist.ts",
    from: "const SyncArgsSchema = z.strictObject({",
    to: "const SyncArgsSchema = z.object({",
    test: "sync arguments reject unknown keys",
    testFile: "extensions/behaviors/steam-store/taglist_test.ts",
  },
  {
    rule: "count max is 1000 (rejected, not clamped)",
    file: "extensions/behaviors/steam-store/catalog.ts",
    from: "count: z.number().int().min(1).max(1000)",
    to: "count: z.number().int().min(1).max(1001)",
    test: "count: 1000 is accepted, 1001 is rejected",
    testFile: "extensions/behaviors/steam-store/catalog_test.ts",
  },
  {
    rule: "GetItems chunks at 100",
    file: "extensions/behaviors/steam-store/items.ts",
    from: "export const GET_ITEMS_CHUNK = 100;",
    to: "export const GET_ITEMS_CHUNK = 101;",
    test: "chunk boundary: 100 IDs is one request, 101 is two",
    testFile: "extensions/behaviors/steam-store/items_test.ts",
  },
  {
    rule: "sort omitted when null",
    file: "extensions/behaviors/steam-store/catalog.ts",
    from: "if (p.sort !== null) query.sort = p.sort;",
    to: "query.sort = p.sort;",
    test: "omits sort when null",
    testFile: "extensions/behaviors/steam-store/catalog_test.ts",
  },
  {
    rule: "Taglist hash reused only for the same language",
    file: "extensions/behaviors/steam-store/taglist.ts",
    from: "prev.data.language === g.language && ",
    to: "true && ",
    test: "a cached table in another language is not offered as unchanged",
    testFile: "extensions/behaviors/steam-store/taglist_test.ts",
  },
  {
    rule: "Short GetItems response is an error",
    file: "extensions/behaviors/steam-store/items.ts",
    from: "if (got.length !== part.length) {",
    to: "if (false) {",
    test: "a short response is an error and nothing is written",
    testFile: "extensions/behaviors/steam-store/items_test.ts",
  },
  {
    rule: "Non-default language/country sent (catalog)",
    file: "extensions/behaviors/steam-store/catalog.ts",
    from: "const input = buildQueryInput({ ...args, language: g.language, countryCode: g.countryCode });",
    to: 'const input = buildQueryInput({ ...args, language: "english", countryCode: "US" });',
    test: "non-default language and country are sent, not hard-coded",
    testFile: "extensions/behaviors/steam-store/catalog_test.ts",
  },
  {
    rule: "Non-default language sent (taglist)",
    file: "extensions/behaviors/steam-store/taglist.ts",
    from: "language: g.language,\n          have_version_hash",
    to: 'language: "english",\n          have_version_hash',
    test: "a non-default language is sent and stored",
    testFile: "extensions/behaviors/steam-store/taglist_test.ts",
  },
  {
    rule: "Non-default language/country sent (items)",
    file: "extensions/behaviors/steam-store/items.ts",
    from: "context: { language: context.language, country_code: context.countryCode },",
    to: 'context: { language: "english", country_code: "US" },',
    test: "a non-default language and country are sent in the request context",
    testFile: "extensions/behaviors/steam-store/items_test.ts",
  },
  {
    rule: "Unrouted request is loud (not retried as transient)",
    file: "fixtures/helpers.ts",
    from: "      controller.abort(err);\n",
    to: "",
    test: "unrouted request fails loudly after exactly 1 call",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "HTTP 408 is retried",
    file: "extensions/lib/steam.ts",
    from: "return status === 408 || status === 429 || status >= 500;",
    to: "return status === 429 || status >= 500;",
    test: "HTTP 408 is retried",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "5xx boundary: 500 retried",
    file: "extensions/lib/steam.ts",
    from: "return status === 408 || status === 429 || status >= 500;",
    to: "return status === 408 || status === 429 || status > 500;",
    test: "5xx boundary: 500 is retried, 499 is not",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "5xx boundary: 499 not retried",
    file: "extensions/lib/steam.ts",
    from: "return status === 408 || status === 429 || status >= 500;",
    to: "return status === 408 || status === 429 || status >= 499;",
    test: "5xx boundary: 500 is retried, 499 is not",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "Retry-After shorter than backoff is ignored",
    file: "extensions/lib/steam.ts",
    from: "const delayMs = Math.max(delays[i], result.retryAfterMs ?? 0);",
    to: "const delayMs = result.retryAfterMs ?? delays[i];",
    test: "429 Retry-After shorter than the backoff does not shorten the wait",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "Non-retryable status = 1 call",
    file: "extensions/lib/steam.ts",
    from: "if (err instanceof SteamHttpError || err instanceof SteamResultError) throw err;",
    to: "if (err instanceof SteamResultError) throw err;",
    test: "non-retryable status fails on the first attempt",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "Per-request timeout aborts and is retried",
    file: "extensions/lib/steam.ts",
    from: "const signals = [AbortSignal.timeout(timeoutMs)];",
    to: "const signals: AbortSignal[] = [];",
    test: "a request that exceeds timeoutMs is aborted and retried",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "Caller abort stops retrying",
    file: "extensions/lib/steam.ts",
    from: "if (opts.signal?.aborted) throw err;",
    to: "",
    test: "a caller abort during a request stops retrying",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "redactUrl truncates long URLs in messages",
    file: "extensions/lib/steam.ts",
    from: "return url.length > 200 ? `${url.slice(0, 200)}…` : url;",
    to: "return url;",
    test: "error messages truncate long URLs",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "getBytes non-retryable = 1 call",
    file: "extensions/lib/steam.ts",
    from: "throw new SteamHttpError(url, res.status, text);",
    to: "return { ok: false, reason: `HTTP ${res.status}` };",
    test: "getBytes: 404 fails on the first attempt",
    testFile: "extensions/lib/steam_test.ts",
  },
  {
    rule: "Tag items (empty asset_url_format) are reported missing",
    file: "extensions/behaviors/steam-store/media.ts",
    from: "} else if (!format) {",
    to: "} else if (false) {",
    test: "a tag (empty asset_url_format) and a failed item are reported missing",
    testFile: "extensions/behaviors/steam-store/media_test.ts",
  },
  {
    rule: "appdetails success:false is an error",
    file: "extensions/behaviors/steam-store/details.ts",
    from: "if (!entry.success) {",
    to: "if (false) {",
    test: "real success:false response is an error and nothing is written",
    testFile: "extensions/behaviors/steam-store/lookups_test.ts",
  },
  {
    rule: "Method arguments are strict (details)",
    file: "extensions/behaviors/steam-store/details.ts",
    from: "const GetArgsSchema = z.strictObject({",
    to: "const GetArgsSchema = z.object({",
    test: "method arguments are strict: a typo'd key is rejected",
    testFile: "extensions/behaviors/steam-store/lookups_test.ts",
  },
  {
    rule: "Method arguments are strict (media)",
    file: "extensions/behaviors/steam-store/media.ts",
    from: "const DownloadArgsSchema = z.strictObject({",
    to: "const DownloadArgsSchema = z.object({",
    test: "download: method arguments are strict",
    testFile: "extensions/behaviors/steam-store/media_test.ts",
  },
  {
    rule: "Non-default cc is sent to appdetails",
    file: "extensions/behaviors/steam-store/details.ts",
    from: "appids: args.appid,\n          cc: g.cc,",
    to: 'appids: args.appid,\n          cc: "us",',
    test: "real captured appdetails stores the raw data block",
    testFile: "extensions/behaviors/steam-store/lookups_test.ts",
  },
  {
    rule: "players: a non-404 HTTP error is rethrown, not reported as result 42",
    file: "extensions/behaviors/steam-store/players.ts",
    from: "if (err instanceof SteamHttpError && err.status === 404) {",
    to: "if (err instanceof SteamHttpError) {",
    test: "a non-404 HTTP error (403) is rethrown",
    testFile: "extensions/behaviors/steam-store/lookups_test.ts",
  },
  {
    rule: "A CDN 404 in media is a SteamHttpError, not retried",
    file: "extensions/lib/steam.ts",
    from: "throw new SteamHttpError(url, res.status, text);",
    to: "throw new Error(`HTTP ${res.status}`);",
    test: "a CDN 404 fails the run instead of writing an empty image",
    testFile: "extensions/behaviors/steam-store/media_test.ts",
  },
  {
    rule: "Gate re-checks every row",
    file: "workflows/workflow-find-op-games.yaml",
    from: ".attributes.rows.all(r,",
    to: ".attributes.rows.exists(r,",
    test: "gate re-checks every row",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Gate checks sexual",
    file: "workflows/workflow-find-op-games.yaml",
    from: "r.reviewCount < inputs.maxReviews && !r.sexual",
    to: "r.reviewCount < inputs.maxReviews",
    test: "gate re-checks every row",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "CSV/rows are sorted by sortBy (stable)",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "const sorted = sortRows(kept, args.sortBy);",
    to: "const sorted = [...kept];",
    test: "sorted pct desc then count desc",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Scan page count must match the marker",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "if (covered.length !== m.pages) {",
    to: "if (false) {",
    test: "marker covering 3 pages with only 2 stored",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "Only success == 1 items become rows",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "if (item.success !== 1) continue;",
    to: "if (false) continue;",
    test: "unsuccessful phantoms are dropped",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "Rows deduped by (item_type, id)",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "if (seen.has(key)) continue;",
    to: "if (false) continue;",
    test: "unsuccessful phantoms are dropped",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "type_filters schema is strict",
    file: "extensions/lib/args.ts",
    from: "export const TypeFiltersSchema = z.strictObject({",
    to: "export const TypeFiltersSchema = z.object({",
    test: "TypeFiltersSchema rejects an unknown key",
    testFile: "extensions/lib/args_test.ts",
  },
  {
    rule: "data_request schema is strict",
    file: "extensions/lib/args.ts",
    from: "export const DataRequestSchema = z.strictObject({",
    to: "export const DataRequestSchema = z.object({",
    test: "DataRequestSchema rejects an unknown key",
    testFile: "extensions/lib/args_test.ts",
  },
  {
    rule: "select method args are strict",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "const SelectArgsSchema = z.strictObject({",
    to: "const SelectArgsSchema = z.object({",
    test: "select args are strict",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "select column objects are strict",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "  z.strictObject({\n    field:",
    to: "  z.object({\n    field:",
    test: "select args are strict",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "onError reaches selectRows",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "selectRows(rows, predicate, args.onError)",
    to: "selectRows(rows, predicate)",
    test: "onError reaches the selector",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "Non-boolean selector result is an error",
    file: "extensions/lib/select.ts",
    from: 'if (typeof result !== "boolean") message',
    to: "if (false) message",
    test: "a non-boolean selector result is an error",
    testFile: "extensions/lib/select_test.ts",
  },
  {
    rule: "Incomplete scan refused without allowPartial",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "if (!m.complete && !allowPartial) {",
    to: "if (false) {",
    test: "an incomplete scan is refused unless allowPartial",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: 'Absent price is "", not "0.00"',
    file: "extensions/lib/enums.ts",
    from: 'value === "") return "";',
    to: 'value === "") return "0.00";',
    test: "not purchasable: empty price, not 0.00",
    testFile: "extensions/lib/rows_test.ts",
  },
  {
    rule: "RFC 4180 quoting (newlines)",
    file: "extensions/lib/select.ts",
    from: '/[",\\r\\n]/.test(value)',
    to: '/[",]/.test(value)',
    test: "CSV quotes commas, quotes and embedded newlines",
    testFile: "extensions/lib/select_test.ts",
  },
  {
    rule: "Descriptor 4 excluded",
    file: "workflows/workflow-find-op-games.yaml",
    from: "|| 4 in contentDescriptorids)",
    to: "|| false)",
    test: "content descriptor 3 or 4 dropped",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Descriptor 3 excluded",
    file: "workflows/workflow-find-op-games.yaml",
    from: "!(3 in contentDescriptorids ||",
    to: "!(false ||",
    test: "content descriptor 3 or 4 dropped",
    testFile: "workflows/workflow-find-op-games_test.ts",
  },
  {
    rule: "Tag names never re-split",
    file: "extensions/lib/rows.ts",
    from: "return tagids.map((id) => names[String(id)] ?? String(id));",
    to: 'return tagids.flatMap((id) => (names[String(id)] ?? String(id)).split(", "));',
    test: "comma names stay whole",
    testFile: "extensions/lib/rows_test.ts",
  },
  {
    rule: "Scan pages read in page order",
    file: "extensions/behaviors/steam-store/select.ts",
    from: ".sort((a, b) => a.n - b.n);",
    to: ";",
    test: "pages read in order",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "writeRows false skips the rows resource",
    file: "extensions/behaviors/steam-store/select.ts",
    from: "if (args.writeRows) {",
    to: "if (true) {",
    test: "writeRows false",
    testFile: "extensions/behaviors/steam-store/select_test.ts",
  },
  {
    rule: "rows-summary distinct-value cutoff is 12",
    file: "extensions/reports/rows-summary.ts",
    from: "if (counts.size > MAX_DISTINCT) {",
    to: "if (counts.size >= MAX_DISTINCT) {",
    test: "exactly MAX_DISTINCT",
    testFile: "extensions/reports/rows-summary_test.ts",
  },
  {
    rule: "rows-summary escapes |",
    file: "extensions/reports/rows-summary.ts",
    from: 'value.replaceAll("|", "\\\\|")',
    to: "value",
    test: "toMarkdown escapes",
    testFile: "extensions/reports/rows-summary_test.ts",
  },
  {
    rule: "rows-summary tie order by value",
    file: "extensions/reports/rows-summary.ts",
    from: "b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0)",
    to: "b.count - a.count",
    test: "tie-break by value",
    testFile: "extensions/reports/rows-summary_test.ts",
  },
];

async function testPasses(testFile: string, filter: string): Promise<boolean> {
  const { code } = await new Deno.Command(DENO, {
    args: ["test", "--allow-read=.", "--deny-net", "--deny-env", "--no-check", "--filter", filter, testFile],
    stdout: "null",
    stderr: "null",
  }).output();
  return code === 0;
}

if (import.meta.main) {
  let failures = 0;
  for (const m of LEDGER) {
    const original = await Deno.readTextFile(m.file);
    const occurrences = original.split(m.from).length - 1;
    if (occurrences !== 1) {
      console.log(
        occurrences === 0
          ? `NOT APPLIED  ${m.rule}: pattern not found in ${m.file}`
          : `AMBIGUOUS    ${m.rule}: pattern occurs ${occurrences}× in ${m.file}`,
      );
      failures++;
      continue;
    }
    if (!(await testPasses(m.testFile, m.test))) {
      console.log(`BASELINE RED ${m.rule}: "${m.test}" fails without the mutation`);
      failures++;
      continue;
    }
    try {
      await Deno.writeTextFile(m.file, original.replace(m.from, m.to));
      const survived = await testPasses(m.testFile, m.test);
      console.log(`${survived ? "SURVIVED    " : "killed      "} ${m.rule}  →  "${m.test}"`);
      if (survived) failures++;
    } finally {
      await Deno.writeTextFile(m.file, original);
    }
  }
  console.log(failures === 0 ? `\nAll ${LEDGER.length} mutations killed.` : `\n${failures} problem(s).`);
  Deno.exit(failures === 0 ? 0 : 1);
}
