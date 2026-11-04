import { assertEquals, assertRejects } from "@std/assert";
import {
  assertRejectsZod,
  assertZodError,
  clone,
  fixture,
  fixtureResponse,
  json,
  stubFetch,
  testContext,
} from "../../../fixtures/helpers.ts";
import { SteamHttpError } from "../../lib/steam.ts";
import { behavior, TAGLIST_INSTANCE } from "./taglist.ts";

const G = { language: "english", baseUrl: "https://api.example.test" };
const FULL = fixture("taglist.json");
const EMPTY = fixture("taglist_empty.json");
const HASH = fixtureResponse<{ version_hash: string }>("taglist.json").version_hash;

const cached = (language = "english") => ({
  versionHash: HASH,
  language,
  fetchedAt: "2026-11-03T00:00:00.000Z",
  count: 1,
  byId: { "9": "Strategy" },
});

Deno.test("sync: real captured tag list is stored as {tagid: name} with its hash", async () => {
  const { http, calls } = stubFetch({ "/IStoreService/GetTagList/v1/": () => FULL });
  const t = testContext({ globalArgs: G });
  await behavior.methods.sync.execute({ force: false, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals([w.specName, w.name, w.data.versionHash, w.data.count], ["taglist", TAGLIST_INSTANCE, HASH, 446]);
  assertEquals((w.data.byId as Record<string, string>)["12095"], "Sexual Content");
  assertEquals(calls[0].url.searchParams.get("language"), "english");
  assertEquals(calls[0].url.searchParams.has("have_version_hash"), false);
  assertEquals(calls[0].url.origin, G.baseUrl);
});

Deno.test("empty response keeps cache and hash: nothing is written", async () => {
  const { http, calls } = stubFetch({ "/IStoreService/GetTagList/v1/": () => EMPTY });
  const t = testContext({ globalArgs: G, storedResources: { [TAGLIST_INSTANCE]: cached() } });
  const out = await behavior.methods.sync.execute({ force: false, _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.get("have_version_hash"), HASH);
  assertEquals(calls[0].url.searchParams.get("language"), "english");
  assertEquals(t.getWrittenResources(), []);
  assertEquals(out.dataHandles, []);
  // The stored table (and its hash) is untouched.
  assertEquals(await t.ctx.readResource(TAGLIST_INSTANCE), cached());
});

Deno.test("a cached table in another language is not offered as unchanged", async () => {
  const { http, calls } = stubFetch({ "/IStoreService/GetTagList/v1/": () => FULL });
  const t = testContext({ globalArgs: G, storedResources: { [TAGLIST_INSTANCE]: cached("french") } });
  await behavior.methods.sync.execute({ force: false, _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.has("have_version_hash"), false);
  assertEquals(t.getWrittenResources().length, 1);
});

Deno.test("force skips the cached hash", async () => {
  const { http, calls } = stubFetch({ "/IStoreService/GetTagList/v1/": () => FULL });
  const t = testContext({ globalArgs: G, storedResources: { [TAGLIST_INSTANCE]: cached() } });
  await behavior.methods.sync.execute({ force: true, _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.has("have_version_hash"), false);
  // The full table replaces the cached one.
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.versionHash, w.data.count], [TAGLIST_INSTANCE, HASH, 446]);
});

Deno.test("empty response with no cache is an error, not an empty table", async () => {
  const { http } = stubFetch({ "/IStoreService/GetTagList/v1/": () => EMPTY });
  const t = testContext({ globalArgs: G });
  await assertRejects(() => behavior.methods.sync.execute({ force: false, _http: http }, t.ctx), Error, "empty");
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("sync: a non-default language is sent and stored, and its hash is reused", async () => {
  const FR = { ...G, language: "french" };
  const first = stubFetch({ "/IStoreService/GetTagList/v1/": () => FULL });
  const t = testContext({ globalArgs: FR });
  await behavior.methods.sync.execute({ force: false, _http: first.http }, t.ctx);
  assertEquals(first.calls[0].url.searchParams.get("language"), "french");
  assertEquals(t.getWrittenResources()[0].data.language, "french");

  // A cached French table offers its hash when syncing French.
  const second = stubFetch({ "/IStoreService/GetTagList/v1/": () => EMPTY });
  const t2 = testContext({ globalArgs: FR, storedResources: { [TAGLIST_INSTANCE]: cached("french") } });
  await behavior.methods.sync.execute({ force: false, _http: second.http }, t2.ctx);
  assertEquals(second.calls[0].url.searchParams.get("language"), "french");
  assertEquals(second.calls[0].url.searchParams.get("have_version_hash"), HASH);
  assertEquals(t2.getWrittenResources(), []);
});

Deno.test("sync arguments reject unknown keys (strict)", () => {
  assertEquals(behavior.methods.sync.arguments.parse({}), { force: false });
  assertZodError(() => behavior.methods.sync.arguments.parse({ force: true, froce: true }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["froce"],
  });
});

Deno.test("a tag list without version_hash is a ZodError, not an unchanged answer", async () => {
  // The captured full response with only version_hash removed.
  const body = clone(FULL) as { response: Record<string, unknown> };
  delete body.response.version_hash;
  const { http } = stubFetch({ "/IStoreService/GetTagList/v1/": () => body });
  const t = testContext({ globalArgs: G, storedResources: { [TAGLIST_INSTANCE]: cached() } });
  await assertRejectsZod(() => behavior.methods.sync.execute({ force: false, _http: http }, t.ctx), {
    // Zod 4 reports the union by the branch that got furthest: the strict "unchanged" `{}`
    // rejects `tags`. That is the right reason: a body with tags but no hash is not "unchanged".
    code: "unrecognized_keys",
    path: [],
    keys: ["tags"],
  });
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("sync: logs what it requests on entry, before the request, and the outcome", async () => {
  // No cache: the entry log says so, then the stored table is logged.
  const full = stubFetch({ "/IStoreService/GetTagList/v1/": () => FULL });
  const t1 = testContext({ globalArgs: G });
  await behavior.methods.sync.execute({ force: false, _http: full.http }, t1.ctx);
  assertEquals(t1.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Fetching the tag list ({language}, cached hash {hash})", [{ language: "english", hash: "none" }]],
    ["Stored {count} tags (hash {hash})", [{ count: 446, hash: HASH }]],
  ]);

  // A usable cache: the entry log carries the hash that is sent, then "unchanged".
  const empty = stubFetch({ "/IStoreService/GetTagList/v1/": () => EMPTY });
  const t2 = testContext({ globalArgs: G, storedResources: { [TAGLIST_INSTANCE]: cached() } });
  await behavior.methods.sync.execute({ force: false, _http: empty.http }, t2.ctx);
  assertEquals(t2.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Fetching the tag list ({language}, cached hash {hash})", [{ language: "english", hash: HASH }]],
    ["Tag list unchanged (hash {hash}); keeping {count} cached tags", [{ hash: HASH, count: 1 }]],
  ]);

  // A non-retryable 400: the entry log is already there when the request fails.
  const failing = stubFetch({ "/IStoreService/GetTagList/v1/": () => json({}, 400) });
  const t3 = testContext({ globalArgs: { ...G, language: "german" } });
  await assertRejects(
    () => behavior.methods.sync.execute({ force: false, _http: failing.http }, t3.ctx),
    SteamHttpError,
  );
  assertEquals(t3.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Fetching the tag list ({language}, cached hash {hash})", [{ language: "german", hash: "none" }]],
  ]);
});

Deno.test("sync: the entry log says hash none when the stored hash is not sent (other language, force)", async () => {
  // A stored table exists and parses in both cases, but its hash is not usable: the log must describe
  // the request actually sent (no have_version_hash), not the stored table.
  for (
    const [label, globals, force] of [
      ["stored table in another language", G, false],
      ["force", G, true],
    ] as const
  ) {
    const { http, calls } = stubFetch({ "/IStoreService/GetTagList/v1/": () => FULL });
    const stored = label === "force" ? cached() : cached("french");
    const t = testContext({ globalArgs: globals, storedResources: { [TAGLIST_INSTANCE]: stored } });
    await behavior.methods.sync.execute({ force, _http: http }, t.ctx);
    assertEquals(calls[0].url.searchParams.has("have_version_hash"), false, label);
    assertEquals(
      t.getLogsByLevel("info").map((l) => [l.message, l.args]),
      [
        ["Fetching the tag list ({language}, cached hash {hash})", [{ language: "english", hash: "none" }]],
        ["Stored {count} tags (hash {hash})", [{ count: 446, hash: HASH }]],
      ],
      label,
    );
  }
});
