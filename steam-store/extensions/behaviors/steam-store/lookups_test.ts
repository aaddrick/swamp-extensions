// Tests for the single-request lookups: categories, players, details.
import { assertEquals, assertInstanceOf, assertRejects } from "@std/assert";
import { fixture, json, stubFetch, testContext } from "../../../fixtures/helpers.ts";
import { SteamResultError } from "../../lib/steam.ts";
import { behavior as categories } from "./categories.ts";
import { behavior as details } from "./details.ts";
import { behavior as players } from "./players.ts";

const API = "https://api.example.test";

Deno.test("categories.sync: real captured list → 72 entries keyed by id", async () => {
  const { http, calls } = stubFetch({
    "/IStoreBrowseService/GetStoreCategories/v1/": () => fixture("categories.json"),
  });
  const t = testContext({ globalArgs: { language: "english", baseUrl: API } });
  await categories.methods.sync.execute({ _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  const byId = w.data.byId as Record<string, { name: string; type: number | null }>;
  assertEquals(w.data.count, 72);
  assertEquals(byId["2"].name, "Single-player");
  assertEquals(byId["2"].type, 1);
  assertEquals(calls[0].inputJson, { language: "english" });
});

Deno.test("players.get: real 200 response stores the count", async () => {
  const { http, calls } = stubFetch({ "/GetNumberOfCurrentPlayers/v1/": () => fixture("players.json") });
  const t = testContext({ globalArgs: { baseUrl: API } });
  await players.methods.get.execute({ appid: 570, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  assertEquals([w.name, w.data.appid, w.data.playerCount], ["players-570", 570, 320905]);
  assertEquals(calls[0].url.searchParams.get("appid"), "570");
});

Deno.test("players.get: real 404 / result 42 is a no-match error, never 0 players", async () => {
  const { http, calls } = stubFetch({ "/GetNumberOfCurrentPlayers/v1/": () => json(fixture("players_404.json"), 404) });
  const t = testContext({ globalArgs: { baseUrl: API } });
  const err = await assertRejects(() => players.methods.get.execute({ appid: 999999999, _http: http }, t.ctx));
  assertInstanceOf(err, SteamResultError);
  assertEquals(err.result, 42);
  assertEquals(calls.length, 1);
  assertEquals(t.getWrittenResources(), []);
});

Deno.test("details.get: real captured appdetails stores the raw data block", async () => {
  const { http, calls } = stubFetch({ "/api/appdetails": () => fixture("appdetails.json") });
  const t = testContext({ globalArgs: { cc: "us", l: "english", baseUrl: "https://store.example.test" } });
  await details.methods.get.execute({ appid: 1145360, _http: http }, t.ctx);
  const [w] = t.getWrittenResources();
  const data = w.data.data as { name: string; steam_appid: number; genres: unknown[] };
  assertEquals([w.name, data.name, data.steam_appid], ["details-1145360", "Hades", 1145360]);
  assertEquals(Array.isArray(data.genres), true);
  assertEquals(
    [...calls[0].url.searchParams.entries()],
    [["appids", "1145360"], ["cc", "us"], ["l", "english"]],
  );
});

Deno.test("details.get: filters are comma-joined", async () => {
  const { http, calls } = stubFetch({ "/api/appdetails": () => ({ "10": { success: true, data: [] } }) });
  const t = testContext({ globalArgs: { cc: "us", l: "english", baseUrl: "https://store.example.test" } });
  await details.methods.get.execute({ appid: 10, filters: ["price_overview", "metacritic"], _http: http }, t.ctx);
  assertEquals(calls[0].url.searchParams.get("filters"), "price_overview,metacritic");
  assertEquals(t.getWrittenResources()[0].data.data, []);
});

Deno.test("details.get: real success:false response is an error and nothing is written", async () => {
  const { http } = stubFetch({ "/api/appdetails": () => fixture("appdetails_missing.json") });
  const t = testContext({ globalArgs: { cc: "us", l: "english", baseUrl: "https://store.example.test" } });
  await assertRejects(() => details.methods.get.execute({ appid: 999999999, _http: http }, t.ctx), SteamResultError);
  assertEquals(t.getWrittenResources(), []);
});
