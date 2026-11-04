import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { fixture, stubFetch, testContext } from "../../../fixtures/helpers.ts";
import { assetUrl, behavior, imageContentType } from "./media.ts";

const CDN = "https://cdn.example.test/store_item_assets/";
const G = { language: "english", countryCode: "US", baseUrl: "https://api.example.test", cdnBase: CDN };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

Deno.test("assetUrl replaces ${FILENAME} and keeps the cache-busting query", () => {
  assertEquals(
    assetUrl(CDN, "steam/apps/1145360/${FILENAME}?t=1758127023", "header.jpg"),
    "https://cdn.example.test/store_item_assets/steam/apps/1145360/header.jpg?t=1758127023",
  );
  assertThrows(() => assetUrl(CDN, "steam/apps/1/", "header.jpg"));
});

Deno.test("imageContentType prefers the header, falls back to the extension", () => {
  assertEquals(imageContentType("image/jpeg; charset=binary", "x.png"), "image/jpeg");
  assertEquals(imageContentType(null, "header.jpg?t=1"), "image/jpeg");
  assertEquals(imageContentType("application/octet-stream", "a.png"), "image/png");
});

Deno.test("download: resolves real asset filenames, writes image files, records missing assets", async () => {
  const hades = fixture<{ response: { store_items: Array<{ assets: Record<string, unknown> }> } }>("items.json")
    .response.store_items[0];
  delete hades.assets.raw_page_background; // an asset this item lacks
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [hades] } }),
    [CDN]: () => new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } }),
  });
  const t = testContext({ globalArgs: G });
  await behavior.methods.download.execute(
    { ids: [{ appid: 1145360 }], assets: ["header", "raw_page_background"], name: "dl", _http: http },
    t.ctx,
  );
  assertEquals(calls[0].inputJson!.data_request, { include_assets: true });
  const files = t.getWrittenFiles();
  assertEquals(files.map((f) => [f.specName, f.name]), [["asset", "appid-1145360-header"]]);
  assertEquals(files[0].content, JPEG);
  assertEquals(calls[1].url.href, `${CDN}steam/apps/1145360/header.jpg?t=1758127023`);
  const summary = t.getWrittenResources()[0].data as { downloaded: unknown[]; missing: Array<{ asset: string }> };
  assertEquals(summary.downloaded.length, 1);
  assertEquals(summary.missing.map((m) => m.asset), ["raw_page_background"]);
});

Deno.test("download: a tag (empty asset_url_format) and a failed item are reported missing, not fetched", async () => {
  const items = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items;
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [items[3], items[5]] } }),
  });
  const t = testContext({ globalArgs: G });
  await behavior.methods.download.execute(
    { ids: [{ tagid: 42804 }, { appid: 999999999 }], assets: ["header"], name: "dl", _http: http },
    t.ctx,
  );
  assertEquals(calls.length, 1);
  const { missing } = t.getWrittenResources()[0].data as { missing: Array<{ reason: string }> };
  assertEquals(missing.map((m) => m.reason), ["no asset_url_format", "item success 15"]);
});

Deno.test("download: a CDN 404 fails the run instead of writing an empty image", async () => {
  const items = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items;
  const { http } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [items[0]] } }),
    [CDN]: () => new Response("nope", { status: 404 }),
  });
  const t = testContext({ globalArgs: G });
  await assertRejects(() =>
    behavior.methods.download.execute({ ids: [{ appid: 1145360 }], assets: ["header"], name: "dl", _http: http }, t.ctx)
  );
  assertEquals([t.getWrittenFiles().length, t.getWrittenResources().length], [0, 0]);
});
