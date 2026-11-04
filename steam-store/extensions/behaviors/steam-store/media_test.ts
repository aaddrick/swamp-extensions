import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { fixture, stubFetch, testContext } from "../../../fixtures/helpers.ts";
import { SteamHttpError } from "../../lib/steam.ts";
import { assetUrl, behavior, imageContentType } from "./media.ts";

const CDN = "https://cdn.example.test/store_item_assets/";
const G = { language: "english", countryCode: "US", baseUrl: "https://api.example.test", cdnBase: CDN };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

Deno.test("assetUrl replaces ${FILENAME} and keeps the cache-busting query", () => {
  assertEquals(
    assetUrl(CDN, "steam/apps/1145360/${FILENAME}?t=1758127023", "header.jpg"),
    "https://cdn.example.test/store_item_assets/steam/apps/1145360/header.jpg?t=1758127023",
  );
  // A cdnBase without the trailing slash still gets exactly one separator.
  assertEquals(
    assetUrl("https://cdn.example.test/store_item_assets", "steam/apps/1145360/${FILENAME}", "header.jpg"),
    "https://cdn.example.test/store_item_assets/steam/apps/1145360/header.jpg",
  );
  assertThrows(() => assetUrl(CDN, "steam/apps/1/", "header.jpg"), Error, "has no ${FILENAME}");
});

Deno.test("download: method arguments are strict (a typo'd key is rejected, not stripped to the default)", () => {
  const args = behavior.methods.download.arguments;
  const valid = { ids: [{ appid: 1 }], assets: ["header"], name: "dl" };
  assertEquals(args.parse(valid).assets, ["header"]);
  // `asset:` instead of `assets:` would otherwise silently download the default header.
  assertThrows(() => args.parse({ ...valid, asset: ["hero_capsule"] }));
  assertThrows(() => args.parse({ ...valid, typo: 1 }));
  // An extra key inside an ID object is rejected too.
  assertThrows(() => args.parse({ ...valid, ids: [{ appid: 1, extra: 2 }] }));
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
  // The harness file writer ignores its overrides argument; record what the behavior passes.
  const writerOverrides: unknown[] = [];
  const createFileWriter = t.ctx.createFileWriter.bind(t.ctx);
  // deno-lint-ignore no-explicit-any
  (t.ctx as any).createFileWriter = (spec: string, name: string, overrides?: unknown) => {
    writerOverrides.push([spec, name, overrides]);
    return createFileWriter(spec, name);
  };
  await behavior.methods.download.execute(
    { ids: [{ appid: 1145360 }], assets: ["header", "raw_page_background"], name: "dl", _http: http },
    t.ctx,
  );
  assertEquals(writerOverrides, [["asset", "appid-1145360-header", { contentType: "image/jpeg" }]]);
  assertEquals(calls[0].inputJson!.data_request, { include_assets: true });
  const files = t.getWrittenFiles();
  assertEquals(files.map((f) => [f.specName, f.name]), [["asset", "appid-1145360-header"]]);
  assertEquals(files[0].content, JPEG);
  assertEquals(calls[1].url.href, `${CDN}steam/apps/1145360/header.jpg?t=1758127023`);
  const [w] = t.getWrittenResources();
  assertEquals(w.name, "dl");
  assertEquals(w.data, {
    downloaded: [{
      id: { appid: 1145360 },
      asset: "header",
      url: `${CDN}steam/apps/1145360/header.jpg?t=1758127023`,
      instance: "appid-1145360-header",
      bytes: 7,
      contentType: "image/jpeg",
    }],
    missing: [{ id: { appid: 1145360 }, asset: "raw_page_background", reason: "item has no such asset" }],
  });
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
  // Full entries: each `missing` row carries the ID it was requested with, in request order.
  assertEquals(t.getWrittenResources()[0].data, {
    downloaded: [],
    missing: [
      { id: { tagid: 42804 }, asset: "header", reason: "no asset_url_format" },
      { id: { appid: 999999999 }, asset: "header", reason: "item success 15" },
    ],
  });
});

Deno.test("download: non-default language and country are sent as the GetItems context", async () => {
  const items = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items;
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [items[3]] } }),
  });
  const t = testContext({ globalArgs: { ...G, language: "german", countryCode: "DE" } });
  await behavior.methods.download.execute(
    { ids: [{ tagid: 42804 }], assets: ["header"], name: "dl", _http: http },
    t.ctx,
  );
  assertEquals(calls.length, 1);
  assertEquals(calls[0].inputJson!.context, { language: "german", country_code: "DE" });
});

Deno.test("download: a CDN 404 fails the run instead of writing an empty image", async () => {
  const items = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items;
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [items[0]] } }),
    [CDN]: () => new Response("nope", { status: 404 }),
  });
  const t = testContext({ globalArgs: G });
  const err = await assertRejects(
    () =>
      behavior.methods.download.execute(
        { ids: [{ appid: 1145360 }], assets: ["header"], name: "dl", _http: http },
        t.ctx,
      ),
    SteamHttpError,
  );
  assertEquals(err.status, 404);
  // GetItems + one CDN request: a 404 is not retried.
  assertEquals(calls.length, 2);
  assertEquals(calls[1].url.href, `${CDN}steam/apps/1145360/header.jpg?t=1758127023`);
  assertEquals([t.getWrittenFiles().length, t.getWrittenResources().length], [0, 0]);
});

Deno.test("download: an empty-string filename is reported missing, not fetched", async () => {
  const hades = fixture<{ response: { store_items: Array<{ assets: Record<string, unknown> }> } }>("items.json")
    .response.store_items[0];
  hades.assets.header = ""; // present but empty: must not build `.../${FILENAME}` with ""
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [hades] } }),
    [CDN]: () => new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } }),
  });
  const t = testContext({ globalArgs: G });
  await behavior.methods.download.execute(
    { ids: [{ appid: 1145360 }], assets: ["header"], name: "dl", _http: http },
    t.ctx,
  );
  assertEquals(calls.length, 1);
  assertEquals(t.getWrittenFiles(), []);
  assertEquals(t.getWrittenResources()[0].data, {
    downloaded: [],
    missing: [{ id: { appid: 1145360 }, asset: "header", reason: "item has no such asset" }],
  });
});
