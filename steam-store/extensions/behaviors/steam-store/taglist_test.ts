import { assertEquals, assertRejects } from "@std/assert";
import { fixture, fixtureResponse, stubFetch, testContext } from "../../../fixtures/helpers.ts";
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
});

Deno.test("empty response with no cache is an error, not an empty table", async () => {
  const { http } = stubFetch({ "/IStoreService/GetTagList/v1/": () => EMPTY });
  const t = testContext({ globalArgs: G });
  await assertRejects(() => behavior.methods.sync.execute({ force: false, _http: http }, t.ctx), Error, "empty");
  assertEquals(t.getWrittenResources(), []);
});
