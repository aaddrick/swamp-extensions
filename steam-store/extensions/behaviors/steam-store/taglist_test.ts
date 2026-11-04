import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { ZodError } from "npm:zod@4";
import { clone, fixture, fixtureResponse, stubFetch, testContext } from "../../../fixtures/helpers.ts";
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
  assertThrows(() => behavior.methods.sync.arguments.parse({ force: true, froce: true }), ZodError, "froce");
});

Deno.test("a tag list without version_hash is a ZodError, not an unchanged answer", async () => {
  // The captured full response with only version_hash removed.
  const body = clone(FULL) as { response: Record<string, unknown> };
  delete body.response.version_hash;
  const { http } = stubFetch({ "/IStoreService/GetTagList/v1/": () => body });
  const t = testContext({ globalArgs: G, storedResources: { [TAGLIST_INSTANCE]: cached() } });
  await assertRejects(() => behavior.methods.sync.execute({ force: false, _http: http }, t.ctx), ZodError);
  assertEquals(t.getWrittenResources(), []);
});
