import { assertEquals, assertRejects } from "@std/assert";
import { type Call, fixture, stubFetch, testContext } from "../../../fixtures/helpers.ts";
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
  assertEquals(items[5].success, 15);
  assertEquals(calls[0].inputJson, {
    ids,
    context: { language: "english", country_code: "US" },
    data_request: { include_assets: true },
  });
  assertEquals(t.getLogsByLevel("warning").length, 1);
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

Deno.test("chunk splits evenly and keeps the remainder", () => {
  assertEquals(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assertEquals(chunk([], 2), []);
});
