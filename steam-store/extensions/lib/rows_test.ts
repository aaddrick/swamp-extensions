import { assertEquals } from "@std/assert";
import { clone, fixtureResponse } from "../../fixtures/helpers.ts";
import { type QueryPage, QueryPageSchema, TagListResponseSchema } from "./schemas.ts";
import { itemTagids, toRow } from "./rows.ts";

// Real parse of a captured Query page and the captured english tag list.
const page: QueryPage = QueryPageSchema.parse(fixtureResponse("query.json"));
const tags = TagListResponseSchema.parse(fixtureResponse("taglist.json"));
const names: Record<string, string> = {};
if ("tags" in tags) { for (const t of tags.tags) names[String(t.tagid)] = t.name; }
const cs = page.store_items!.find((i) => i.appid === 10)!;

Deno.test("real item: Counter-Strike flattens with reviews, price, tags, platforms", () => {
  const row = toRow(cs, names);
  assertEquals(row.appid, 10);
  assertEquals(row.name, "Counter-Strike");
  assertEquals(row.reviewScore, 9);
  assertEquals(typeof row.reviewCount, "number");
  assertEquals(row.reviewCount, cs.reviews!.summary_filtered!.review_count);
  assertEquals(row.percentPositive, cs.reviews!.summary_filtered!.percent_positive);
  assertEquals(row.priceCents, 999);
  assertEquals(row.price, "9.99");
  assertEquals(row.contentDescriptorids, [2, 5]);
  assertEquals(row.tagids.length, 20);
  assertEquals(row.tagNames.length, 20);
  assertEquals(row.tagNames[0], names[String(row.tagids[0])]);
  assertEquals(row.windows, true);
  assertEquals(row.url, "https://store.steampowered.com/app/10");
  assertEquals(row.releaseDate.length, 10);
});

Deno.test("absent review summary is null, never a defaulted 0", () => {
  const item = clone(cs);
  delete item.reviews;
  const row = toRow(item, names);
  assertEquals([row.reviewScore, row.reviewCount, row.percentPositive, row.reviewScoreLabel], [null, null, null, null]);
});

Deno.test("present summary with omitted fields is protobuf zero", () => {
  const item = clone(cs);
  item.reviews = { summary_filtered: { review_score_label: "No user reviews" } };
  const row = toRow(item, names);
  assertEquals([row.reviewScore, row.reviewCount, row.percentPositive], [0, 0, 0]);
});

Deno.test("free game: price 0.00, no original price or discount", () => {
  const item = clone(cs);
  item.is_free = true;
  const row = toRow(item, names);
  assertEquals([row.price, row.priceCents, row.originalPrice, row.discountPct], ["0.00", 0, "", null]);
});

Deno.test("not purchasable: empty price, not 0.00", () => {
  const item = clone(cs);
  delete item.best_purchase_option;
  const row = toRow(item, names);
  assertEquals([row.price, row.priceCents], ["", null]);
});

Deno.test("discount fields come from best_purchase_option", () => {
  const item = clone(cs);
  item.best_purchase_option = { final_price_in_cents: "399", original_price_in_cents: "499", discount_pct: 20 };
  const row = toRow(item, names);
  assertEquals([row.price, row.originalPrice, row.discountPct], ["3.99", "4.99", 20]);
});

Deno.test("absent mac/steamos_linux mean false; deck category maps to a label", () => {
  const item = clone(cs);
  item.platforms = { windows: true, steam_deck_compat_category: 2 };
  const row = toRow(item, names);
  assertEquals([row.windows, row.mac, row.linux, row.deckCompat, row.deckCompatLabel], [
    true,
    false,
    false,
    2,
    "Playable",
  ]);
});

Deno.test("tag names map by ID; unknown IDs fall back to the number; comma names stay whole", () => {
  const item = clone(cs);
  item.tags = [{ tagid: 84 }, { tagid: 424242 }];
  const row = toRow(item, { "84": "Design, Illustration" });
  assertEquals(row.tagids, [84, 424242]);
  assertEquals(row.tagNames, ["Design, Illustration", "424242"]);
});

Deno.test("itemTagids prefers tags[] order and falls back to tagids", () => {
  assertEquals(itemTagids({ tags: [{ tagid: 2 }, { tagid: 1 }], tagids: [1, 2] }), [2, 1]);
  assertEquals(itemTagids({ tagids: [5] }), [5]);
  assertEquals(itemTagids({}), []);
});
