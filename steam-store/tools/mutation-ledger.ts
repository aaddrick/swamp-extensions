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
    from: "reviewCount < ${{ inputs.maxReviews }}",
    to: "reviewCount <= ${{ inputs.maxReviews }}",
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
    if (!original.includes(m.from)) {
      console.log(`NOT APPLIED  ${m.rule}: pattern not found in ${m.file}`);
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
