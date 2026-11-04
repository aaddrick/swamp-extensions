// Tests for `@aaddrick/steam-store/categories` (IStoreBrowseService/GetStoreCategories).
import { assert, assertEquals, assertMatch, assertRejects } from "@std/assert";
import { assertRejectsZod, assertZodError, clone, fixture, stubFetch, testContext } from "../../../fixtures/helpers.ts";
import { behavior as categories } from "./categories.ts";

const API = "https://api.example.test";
const PATH = "/IStoreBrowseService/GetStoreCategories/v1/";

type Captured = { response: { categories: Array<Record<string, unknown>> } };
const CAPTURED = fixture<Captured>("categories.json");

/** A clone of captured category `id`, so a test can edit it without touching the shared copy. */
function capturedCategory(id: number): Record<string, unknown> {
  const c = CAPTURED.response.categories.find((c) => c.categoryid === id);
  if (!c) throw new Error(`category ${id} is not in categories.json`);
  return clone(c);
}

Deno.test("categories: method arguments are strict: a typo'd key is rejected, not stripped", () => {
  assertEquals(categories.methods.sync.arguments.parse({}), {});
  assertZodError(() => categories.methods.sync.arguments.parse({ typo: 1 }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["typo"],
  });
});

Deno.test("categories.sync: real captured list → 72 entries keyed by id", async () => {
  const { http, calls } = stubFetch({ [PATH]: () => fixture("categories.json") });
  // Non-default language: proves it is sent and stored, not hard-coded. (The
  // capture itself is English; only the request/storage path is under test.)
  const t = testContext({ globalArgs: { language: "german", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  const byId = w.data.byId as Record<string, { name: string; type: number | null; internal_name: string | null }>;
  assertEquals([w.name, w.data.language, w.data.count], ["categories", "german", 72]);
  assertEquals(Object.keys(byId).length, 72);
  // Request shape: one GET to the service path, carrying only `input_json`.
  assertEquals(calls.length, 1);
  assertEquals(calls[0].method, "GET");
  assertEquals(calls[0].url.origin + calls[0].url.pathname, API + PATH);
  assertEquals([...calls[0].url.searchParams.keys()], ["input_json"]);
  assertEquals(calls[0].inputJson, { language: "german" });
  // One captured category of each `type` group named in the module doc.
  assertEquals(byId["10"], { name: "Game demo", type: 0, internal_name: "Game Demo" });
  assertEquals(byId["2"], { name: "Single-player", type: 1, internal_name: "Single-player" });
  assertEquals(byId["50"], { name: "Additional High-Quality Audio", type: 2, internal_name: "High-Quality Audio" });
  assertEquals(byId["28"], { name: "Full controller support", type: 3, internal_name: "Full Controller Support" });
});

Deno.test("categories.sync: a category without `type` stores type null", async () => {
  // Derived from the capture: Steam omits default values, so an absent `type`
  // must become null, not be dropped or defaulted. Hand-edited copy of category 2.
  const single = capturedCategory(2);
  delete single.type;
  const { http } = stubFetch({ [PATH]: () => ({ response: { categories: [single] } }) });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals(w.data.byId, { "2": { name: "Single-player", type: null, internal_name: "Single-player" } });
  assertEquals(w.data.count, 1);
});

Deno.test('categories.sync: a category without `display_name` stores name "", not the internal name', async () => {
  // Derived from the capture: category 2 with `display_name` deleted. Its
  // `internal_name` ("Single-player") is still present, so a fallback to it
  // would show up here.
  const single = capturedCategory(2);
  delete single.display_name;
  const { http } = stubFetch({ [PATH]: () => ({ response: { categories: [single] } }) });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals(w.data.byId, { "2": { name: "", type: 1, internal_name: "Single-player" } });
});

Deno.test('categories.sync: a category without `internal_name` stores internal_name null, not ""', async () => {
  // Derived from the capture: category 2 with `internal_name` deleted.
  const single = capturedCategory(2);
  delete single.internal_name;
  const { http } = stubFetch({ [PATH]: () => ({ response: { categories: [single] } }) });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals(w.data.byId, { "2": { name: "Single-player", type: 1, internal_name: null } });
});

Deno.test("categories.sync: a malformed body (string categoryid) is a ZodError and nothing is written", async () => {
  // Derived from the capture: the full captured list with category 2's
  // `categoryid` changed from the number 2 to the string "2".
  const body = clone(CAPTURED);
  const target = body.response.categories.find((c) => c.categoryid === 2)!;
  target.categoryid = "2";
  const index = body.response.categories.indexOf(target);
  const { http, calls } = stubFetch({ [PATH]: () => body });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await assertRejectsZod(() => categories.methods.sync.execute({ _http: http }, t.ctx), {
    code: "invalid_type",
    path: ["categories", index, "categoryid"],
  });
  assertEquals(calls.length, 1);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("categories.sync: an empty category list is an error and nothing is written", async () => {
  // Hand-written body: an empty list has not been seen from Steam.
  const { http } = stubFetch({ [PATH]: () => ({ response: { categories: [] } }) });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await assertRejects(() => categories.methods.sync.execute({ _http: http }, t.ctx), Error, "returned no categories");
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("categories.sync: defaults are language english and the real API host", async () => {
  const g = categories.globalArguments.parse({});
  assertEquals(g, { language: "english" });
  assertEquals(g.baseUrl, undefined);
  // Routed by path, so a request to the wrong host still reaches the origin
  // assertion below and fails there, instead of going unrouted (which fails
  // the module and reports the test cancelled).
  const { http, calls } = stubFetch({ [PATH]: () => fixture("categories.json") });
  const t = testContext({ globalArgs: g });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url.origin, "https://api.steampowered.com");
  assertEquals(calls[0].inputJson, { language: "english" });
  const [w] = t.getWrittenResources();
  assertEquals([w.data.language, w.data.count], ["english", 72]);
});

Deno.test("categories.sync: fetchedAt is the ISO time of the run", async () => {
  const { http } = stubFetch({ [PATH]: () => fixture("categories.json") });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  const before = Date.now();
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const after = Date.now();
  const fetchedAt = t.getWrittenResources()[0].data.fetchedAt as string;
  assertMatch(fetchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const at = Date.parse(fetchedAt);
  assert(before <= at && at <= after, `fetchedAt ${fetchedAt} is outside the run (${before}..${after})`);
});

Deno.test("categories.sync: logs what it fetches and what it stored", async () => {
  const { http } = stubFetch({ [PATH]: () => fixture("categories.json") });
  const t = testContext({ globalArgs: { language: "german", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Fetching store categories ({language})", [{ language: "german" }]],
    ["Stored {count} categories ({language})", [{ count: 72, language: "german" }]],
  ]);
});
