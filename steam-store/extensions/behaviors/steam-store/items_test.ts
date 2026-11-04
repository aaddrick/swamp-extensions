import { assertEquals, assertRejects } from "@std/assert";
import { assertZodError, type Call, fixture, stubFetch, testContext } from "../../../fixtures/helpers.ts";
import { behavior, chunk } from "./items.ts";

const G = { language: "english", countryCode: "US", baseUrl: "https://api.example.test" };
const PATH = "/IStoreBrowseService/GetItems/v1/";

Deno.test("get: all five ID kinds against the real captured response, order preserved", async () => {
  const { http, calls } = stubFetch({ [PATH]: () => fixture("items.json") });
  const ids = [
    { appid: 1145360 },
    { packageid: 7 },
    { bundleid: 61368 },
    { tagid: 42804 },
    { creatorid: 3584665 },
    { appid: 999999999 },
  ];
  const t = testContext({ globalArgs: G });
  await behavior.methods.get.execute({ ids, dataRequest: { include_assets: true }, name: "items", _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  const items = w.data.store_items as Array<{ item_type: number; id: number; success: number }>;
  assertEquals(items.map((i) => [i.item_type, i.id]), [[0, 1145360], [1, 7], [2, 61368], [4, 42804], [5, 3584665], [
    0,
    999999999,
  ]]);
  // An unknown appid is answered in place with a stub item: kept (order is
  // positional) but carrying appid 0 and an empty name, so consumers must
  // filter success !== 1.
  assertEquals(items[5] as Record<string, unknown>, {
    item_type: 0,
    id: 999999999,
    success: 15,
    visible: false,
    name: "",
    store_url_path: "app/0/",
    store_url_slug: "",
    appid: 0,
  });
  assertEquals(calls[0].inputJson, {
    ids,
    context: { language: "english", country_code: "US" },
    data_request: { include_assets: true },
  });
  assertEquals(calls[0].url.origin, G.baseUrl);
  // The stored result records what was asked for, in request order.
  assertEquals([w.specName, w.name], ["items", "items"]);
  assertEquals(w.data.ids, ids);
  assertEquals(w.data.dataRequest, { include_assets: true });
  // One stub item: one warning naming the count.
  const warnings = t.getLogsByLevel("warning") as Array<{ message: string; args: unknown[] }>;
  assertEquals(warnings.length, 1);
  assertEquals(warnings[0].args, [{ failed: 1, total: 6 }]);
});

Deno.test("get: chunks at 100 IDs per request and concatenates in order", async () => {
  const echo = (call: Call) => ({
    response: {
      store_items: (call.inputJson!.ids as Array<{ appid: number }>).map((i) => ({ appid: i.appid, success: 1 })),
    },
  });
  const { http, calls } = stubFetch({ [PATH]: echo });
  const ids = Array.from({ length: 250 }, (_, i) => ({ appid: i + 1 }));
  const t = testContext({ globalArgs: G });
  await behavior.methods.get.execute({ ids, dataRequest: {}, name: "many", _http: http }, t.ctx);
  assertEquals(calls.map((c) => (c.inputJson!.ids as unknown[]).length), [100, 100, 50]);
  const got = (t.getWrittenResources()[0].data.store_items as Array<{ appid: number }>).map((i) => i.appid);
  assertEquals(got, ids.map((i) => i.appid));
});

Deno.test("get: a short response is an error and nothing is written", async () => {
  const { http } = stubFetch({ [PATH]: () => ({ response: { store_items: [{ appid: 1, success: 1 }] } }) });
  const t = testContext({ globalArgs: G });
  await assertRejects(
    () =>
      behavior.methods.get.execute(
        { ids: [{ appid: 1 }, { appid: 2 }], dataRequest: {}, name: "x", _http: http },
        t.ctx,
      ),
    Error,
    "returned 1 items for 2 IDs",
  );
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("get: chunk boundary: 100 IDs is one request, 101 is two", async () => {
  const echo = (call: Call) => ({
    response: {
      store_items: (call.inputJson!.ids as Array<{ appid: number }>).map((i) => ({ appid: i.appid, success: 1 })),
    },
  });
  for (const [n, sizes] of [[100, [100]], [101, [100, 1]]] as const) {
    const { http, calls } = stubFetch({ [PATH]: echo });
    const ids = Array.from({ length: n }, (_, i) => ({ appid: i + 1 }));
    const t = testContext({ globalArgs: G });
    await behavior.methods.get.execute({ ids, dataRequest: {}, name: "edge", _http: http }, t.ctx);
    assertEquals(calls.map((c) => (c.inputJson!.ids as unknown[]).length), [...sizes]);
  }
});

Deno.test("get: a non-default language and country are sent in the request context", async () => {
  const { http, calls } = stubFetch({ [PATH]: () => ({ response: { store_items: [{ appid: 10, success: 1 }] } }) });
  const t = testContext({ globalArgs: { ...G, language: "french", countryCode: "FR" } });
  await behavior.methods.get.execute({ ids: [{ appid: 10 }], dataRequest: {}, name: "fr", _http: http }, t.ctx);
  assertEquals(calls[0].inputJson!.context, { language: "french", country_code: "FR" });
});

Deno.test("get arguments reject unknown keys (strict), including nested ids and dataRequest", () => {
  const valid = { ids: [{ appid: 1 }] };
  assertEquals(behavior.methods.get.arguments.parse(valid), { ids: [{ appid: 1 }], dataRequest: {}, name: "items" });
  assertZodError(() => behavior.methods.get.arguments.parse({ ...valid, data_request: {} }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["data_request"],
  });
  assertZodError(
    () => behavior.methods.get.arguments.parse({ ...valid, dataRequest: { include_review: true } }),
    { code: "unrecognized_keys", path: ["dataRequest"], keys: ["include_review"] },
  );
  // Exactly one known key per ID object.
  assertZodError(() => behavior.methods.get.arguments.parse({ ids: [{ appid: 1, packageid: 2 }] }), {
    code: "invalid_union",
    path: ["ids", 0],
  });
  assertZodError(() => behavior.methods.get.arguments.parse({ ids: [{ appId: 1 }] }), {
    code: "invalid_union",
    path: ["ids", 0],
  });
});

Deno.test("chunk splits evenly and keeps the remainder", () => {
  assertEquals(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assertEquals(chunk([], 2), []);
});

Deno.test("get: logs what it fetches and how many items it stored", async () => {
  const { http } = stubFetch({ [PATH]: () => fixture("items.json") });
  const ids = [
    { appid: 1145360 },
    { packageid: 7 },
    { bundleid: 61368 },
    { tagid: 42804 },
    { creatorid: 3584665 },
    { appid: 999999999 },
  ];
  const t = testContext({ globalArgs: { ...G, language: "german", countryCode: "DE" } });
  await behavior.methods.get.execute({ ids, dataRequest: {}, name: "batch", _http: http }, t.ctx);
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Fetching {n} store items ({language}, {countryCode})", [{ n: 6, language: "german", countryCode: "DE" }]],
    ["Stored {n} store items as {name}", [{ n: 6, name: "batch" }]],
  ]);
  // One of the six (appid 999999999, success 15) failed: the warning carries failed 1 of total 6, and
  // the stored count above is all six items, not the five successful ones. (Requested and stored
  // counts cannot differ on a successful run: fetchItems throws on a short response.)
  assertEquals(t.getLogsByLevel("warning").map((l) => [l.message, l.args]), [
    ["{failed} of {total} items returned success != 1", [{ failed: 1, total: 6 }]],
  ]);
});
