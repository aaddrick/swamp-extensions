import { assertEquals, assertRejects, assertStrictEquals, assertThrows } from "@std/assert";
import {
  assertRejectsZod,
  assertZodError,
  fixture,
  hang,
  settlesWithin,
  stubFetch,
  testContext,
} from "../../../fixtures/helpers.ts";
import { SteamHttpError, SteamRetryExhaustedError } from "../../lib/steam.ts";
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
  assertZodError(() => args.parse({ ...valid, asset: ["hero_capsule"] }), {
    code: "unrecognized_keys",
    path: [],
    keys: ["asset"],
  });
  assertZodError(() => args.parse({ ...valid, typo: 1 }), { code: "unrecognized_keys", path: [], keys: ["typo"] });
  // An extra key inside an ID object is rejected too.
  assertZodError(() => args.parse({ ...valid, ids: [{ appid: 1, extra: 2 }] }), {
    code: "unrecognized_keys",
    path: ["ids", 0],
    keys: ["extra"],
  });
});

Deno.test("download: maxIds caps the ids per run (default 100) and can be raised", () => {
  const args = behavior.methods.download.arguments;
  const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ appid: i + 1 }));
  // Default 100: 100 accepted, 101 rejected at ["ids"].
  assertEquals(args.parse({ ids: ids(100) }).maxIds, 100);
  assertZodError(() => args.parse({ ids: ids(101) }), { code: "too_big", path: ["ids"] });
  // Raised deliberately: 101 is fine under 150, 151 is not.
  assertEquals(args.parse({ ids: ids(101), maxIds: 150 }).ids.length, 101);
  assertZodError(() => args.parse({ ids: ids(151), maxIds: 150 }), { code: "too_big", path: ["ids"] });
  // Lowered: the cap is maxIds itself, inclusive.
  assertEquals(args.parse({ ids: ids(2), maxIds: 2 }).ids.length, 2);
  assertZodError(() => args.parse({ ids: ids(3), maxIds: 2 }), { code: "too_big", path: ["ids"] });
  // maxIds must be a positive integer.
  assertZodError(() => args.parse({ ids: ids(1), maxIds: 0 }), { code: "too_small", path: ["maxIds"] });
  assertZodError(() => args.parse({ ids: ids(1), maxIds: -1 }), { code: "too_small", path: ["maxIds"] });
  assertZodError(() => args.parse({ ids: ids(1), maxIds: 1.5 }), { code: "invalid_type", path: ["maxIds"] });
  const err = assertZodError(() => args.parse({ ids: ids(101) }), { code: "too_big", path: ["ids"] });
  assertEquals(
    err.issues.find((i) => i.code === "too_big")!.message,
    "101 ids exceeds maxIds (100); raise maxIds or split the run",
  );
});

Deno.test("download: over maxIds, a swamp-shaped run fails validation before any request", async () => {
  // GetItems is routed, so if validation let this through the run would proceed and make requests.
  const { http, calls } = stubFetch({ "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [] } }) });
  const t = testContext({ globalArgs: G });
  const ids = Array.from({ length: 101 }, (_, i) => ({ appid: i + 1 }));
  // swamp validates the method args (with the globals merged in) and only then calls execute.
  await assertRejectsZod(
    async () => {
      const parsed = behavior.methods.download.arguments.parse({ ...G, ids });
      await behavior.methods.download.execute({ ...parsed, _http: http } as never, t.ctx);
    },
    { code: "too_big", path: ["ids"] },
  );
  assertEquals(calls.length, 0);
  assertEquals(t.getWrittenResources(), []);
  assertEquals(t.getWrittenFiles(), []);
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

Deno.test("download: a CDN 404 is reported missing, not retried and not written as an empty image", async () => {
  const items = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items;
  const { http, calls, sleeps } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [items[0]] } }),
    [CDN]: () => new Response("nope", { status: 404 }), // hand-written CDN answer
  });
  const t = testContext({ globalArgs: G });
  await behavior.methods.download.execute(
    { ids: [{ appid: 1145360 }], assets: ["header"], name: "dl", _http: http },
    t.ctx,
  );
  // GetItems + one CDN request: a 404 is not retried.
  assertEquals([calls.length, sleeps], [2, []]);
  assertEquals(calls[1].url.href, `${CDN}steam/apps/1145360/header.jpg?t=1758127023`);
  assertEquals(t.getWrittenFiles(), []);
  assertEquals(t.getWrittenResources()[0].data, {
    downloaded: [],
    missing: [{ id: { appid: 1145360 }, asset: "header", reason: "CDN HTTP 404" }],
  });
});

/**
 * GetItems is the captured Hades response; the CDN answers are hand-written:
 * 200 with a stub JPEG for `header` and `hero_capsule`, `status` for `library_capsule`.
 */
function cdnWithFailingLibraryCapsule(failure: () => Response) {
  const hades = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items[0];
  return stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [hades] } }),
    [CDN]: (call) =>
      call.url.pathname.endsWith("/library_600x900.jpg")
        ? failure()
        : new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } }),
  });
}
const THREE = ["header", "library_capsule", "hero_capsule"] as const;

for (const status of [404, 403]) {
  Deno.test(`download: a later asset's CDN ${status} is recorded missing and the run continues`, async () => {
    const { http, calls } = cdnWithFailingLibraryCapsule(() => new Response("no", { status }));
    const t = testContext({ globalArgs: G });
    const result = await behavior.methods.download.execute(
      { ids: [{ appid: 1145360 }], assets: [...THREE], name: "dl", _http: http },
      t.ctx,
    );
    // Every asset was requested once, in order; the one after the failure too.
    assertEquals(calls.slice(1).map((c) => c.url.pathname.split("/").pop()), [
      "header.jpg",
      "library_600x900.jpg",
      "hero_capsule.jpg",
    ]);
    assertEquals(t.getWrittenFiles().map((f) => f.name), ["appid-1145360-header", "appid-1145360-hero_capsule"]);
    const [w] = t.getWrittenResources();
    // Returned handles: both asset files, in download order, then the summary.
    assertEquals(result.dataHandles, [...t.getWrittenFiles().map((f) => f.handle), w.handle]);
    assertEquals(w.name, "dl");
    assertEquals((w.data.downloaded as Array<{ instance: string }>).map((d) => d.instance), [
      "appid-1145360-header",
      "appid-1145360-hero_capsule",
    ]);
    assertEquals(w.data.missing, [{ id: { appid: 1145360 }, asset: "library_capsule", reason: `CDN HTTP ${status}` }]);
    assertEquals(
      t.getLogsByLevel("warning").map((l) => l.args),
      [[{ asset: "library_capsule", kind: "appid", value: 1145360, status }]],
    );
  });
}

Deno.test("download: a later asset that exhausts retries fails the run with no files and no summary", async () => {
  const { http, sleeps } = cdnWithFailingLibraryCapsule(() => new Response("busy", { status: 503 }));
  const t = testContext({ globalArgs: G });
  await assertRejects(
    () =>
      behavior.methods.download.execute(
        { ids: [{ appid: 1145360 }], assets: [...THREE], name: "dl", _http: http },
        t.ctx,
      ),
    SteamRetryExhaustedError,
  );
  assertEquals(sleeps.length, 5);
  // `header` was fetched before the failure but is not stored: nothing is left without a summary.
  assertEquals([t.getWrittenFiles().length, t.getWrittenResources().length], [0, 0]);
});

Deno.test("download: a non-404/403 CDN error (400) fails the run with nothing written", async () => {
  const { http, calls } = cdnWithFailingLibraryCapsule(() => new Response("bad", { status: 400 }));
  const t = testContext({ globalArgs: G });
  const err = await assertRejects(
    () =>
      behavior.methods.download.execute(
        { ids: [{ appid: 1145360 }], assets: [...THREE], name: "dl", _http: http },
        t.ctx,
      ),
    SteamHttpError,
  );
  assertEquals(err.status, 400);
  // Stops at the failing asset: GetItems, header, library_capsule.
  assertEquals(calls.length, 3);
  assertEquals([t.getWrittenFiles().length, t.getWrittenResources().length], [0, 0]);
});

Deno.test("download: cancelling ctx.signal mid-download fails the run with nothing written", async () => {
  // swamp cancels while the second asset (library_capsule) is in flight; that request then hangs until
  // its signal aborts, as a real fetch would. `header` was already fetched but must not be written.
  const ac = new AbortController();
  const reason = new Error("swamp cancelled the run");
  const hades = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items[0];
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [hades] } }),
    [CDN]: (call) => {
      if (!call.url.pathname.endsWith("/library_600x900.jpg")) {
        return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      ac.abort(reason);
      return hang(call);
    },
  });
  const t = testContext({ globalArgs: G, signal: ac.signal });
  const run = behavior.methods.download.execute(
    { ids: [{ appid: 1145360 }], assets: [...THREE], name: "dl", _http: http },
    t.ctx,
  );
  const err = await assertRejects(() => settlesWithin(run, 2000, "cancelled download"), Error, "swamp cancelled");
  assertStrictEquals(err, reason);
  // GetItems, header, then library_capsule (cancelled, not retried); hero_capsule is never requested.
  assertEquals(calls.slice(1).map((c) => c.url.pathname.split("/").pop()), ["header.jpg", "library_600x900.jpg"]);
  assertEquals([t.getWrittenFiles().length, t.getWrittenResources().length], [0, 0]);
  assertEquals(t.getLogsByLevel("warning"), []);
});

Deno.test("download: logs what it fetches on entry", async () => {
  const items = fixture<{ response: { store_items: unknown[] } }>("items.json").response.store_items;
  // Two items (a tag and a nonexistent app, both with no assets) and three asset names, so the
  // item count (2), the asset count (3) and the missing count (2 × 3 = 6) all differ.
  const { http } = stubFetch({
    "/IStoreBrowseService/GetItems/v1/": () => ({ response: { store_items: [items[3], items[5]] } }),
  });
  const t = testContext({ globalArgs: G });
  await behavior.methods.download.execute(
    {
      ids: [{ tagid: 42804 }, { appid: 999999999 }],
      assets: ["header", "hero_capsule", "library_capsule"],
      name: "dl",
      _http: http,
    },
    t.ctx,
  );
  assertEquals(t.getLogsByLevel("info").map((l) => [l.message, l.args]), [
    ["Downloading {assets} for {n} items", [{ assets: "header, hero_capsule, library_capsule", n: 2 }]],
    ["Downloaded {n} assets; {m} requested assets missing", [{ n: 0, m: 6 }]],
  ]);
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

Deno.test("download: maxIds counts ids as given, duplicates included", () => {
  // Pins the current rule: every listed id is fetched (no dedupe in execute), so 101 entries with one
  // duplicate exceed the default cap of 100 even though only 100 are distinct.
  const args = behavior.methods.download.arguments;
  const withDup = [...Array.from({ length: 100 }, (_, i) => ({ appid: i + 1 })), { appid: 1 }];
  assertZodError(() => args.parse({ ids: withDup }), { code: "too_big", path: ["ids"] });
  // At the boundary: 100 entries with a duplicate (99 distinct) are accepted.
  assertEquals(args.parse({ ids: [...withDup.slice(0, 99), { appid: 1 }] }).ids.length, 100);
});
