# API notes

Distilled from the reference spec at `steamstats/docs/api/` (observed 2026-11-03). None of these Steam store endpoints
are documented by Valve; any of this can change without notice.

## Conventions (Steam service methods)

- Host `https://api.steampowered.com/`, path `/{Interface}/{Method}/v{N}/`.
- GET only (POST → 405). No API key.
- Protobuf-backed methods take one `input_json` parameter (URL-encoded JSON). Invalid JSON → 400. **Unknown fields are
  silently ignored** — an unknown `type_filters` key behaves like no filter. The toolkit's method argument schemas are
  strict (`z.strictObject`) for this reason: a typo'd key such as `filter:` on `details` or `asset:` on `media` is
  rejected instead of being dropped and silently falling back to the default.
- Payloads are wrapped in `{"response": {...}}`. Default values (false, 0, []) are omitted, so every field is optional.
- 64-bit integers (prices in cents) arrive as JSON strings.

## Endpoints in the toolkit

| Behavior     | Endpoint                                                                    | Verification                                                                                                                                                                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog`    | `IStoreQueryService/Query/v1`                                               | **live-verified 2026-11-03**: `query` (3-item page, appids 10/20/30 under sort 2, same structure as the capture) and `start` past the end; `scan` completed live on a 17-item filter and its resume hit the empty end-of-results page. Paging and sort stability beyond that: observed live by the reference project |
| `taglist`    | `IStoreService/GetTagList/v1`                                               | **live-verified 2026-11-03**: full list, then `{}` for the stored `have_version_hash`; `{}` without `language`                                                                                                                                                                                                       |
| `items`      | `IStoreBrowseService/GetItems/v1`                                           | **live-verified 2026-11-03**: all five ID kinds plus a nonexistent appid, request order kept, same structure as the capture                                                                                                                                                                                          |
| `media`      | CDN `shared.akamai.steamstatic.com/store_item_assets/` + `asset_url_format` | **live-verified 2026-11-03**: Hades `header.jpg` → 200 `image/jpeg` (56 KB, JPEG magic bytes); a tag reported missing                                                                                                                                                                                                |
| `categories` | `IStoreBrowseService/GetStoreCategories/v1`                                 | **live-verified 2026-11-03**: 72 categories, all four `type` values 0–3, same structure as the capture                                                                                                                                                                                                               |
| `players`    | `ISteamUserStats/GetNumberOfCurrentPlayers/v1`                              | **live-verified 2026-11-03**: 200 for a popular app, 404 / result 42 for a nonexistent one, 0-player shape captured (below)                                                                                                                                                                                          |
| `details`    | `store.steampowered.com/api/appdetails`                                     | **live-verified 2026-11-03**: success (same structure as the capture), `success: false`, `filters=price_overview` on a free app (`data: []`), comma-separated `appids` → 400 without the filter                                                                                                                      |

"Live-verified" means both live layers passed on that date: the contract suite (`deno task test:live`,
`live/steam_live.ts`: production `execute` with real fetch and retries, production Zod schemas, structural drift against
the fixtures) and the end-to-end `live-smoke` swamp workflow (every behavior method once through `swamp workflow run`,
ending in an assert gate). See `docs/testing-methodology.md`, "Live tests". The offline suite still runs only on the
captures.

## Behaviour worth knowing

- **Query `sort`**: omitted = random order per request (paging skips and repeats); 1 = same set, order varies; 2 =
  stable, appid ascending; 4 = stable, roughly newest first; 3 and 5–13 unstable. None sorts by review count.
- **Query `count`** is clamped to 1000. `start` past the end → 200 with `count: 0` and no `ids` / `store_items`.
- **Query `include_videos`** returned the same total as no filter: probably not a recognised key. Exposed, documented as
  a no-op.
- **Omitting `data_request`** returns `metadata` + `ids` only; `{}` returns base fields.
- **GetTagList** without `language` returns `{"response": {}}` — identical to the "unchanged" answer for a matching
  `have_version_hash`. `taglist` always sends `language` and only offers a hash cached for the same language.
- **GetItems**: nonexistent appid → `success: 15`, `appid: 0`, empty name. Order matches the request. 100 IDs per call
  verified, 250 seen, ceiling unverified; chunked at 100.
- **Tag items** (`{"tagid": N}`) return `asset_url_format: ""`; `media` reports them as having no assets.
- **players**: nonexistent appid → HTTP 404 `{"response":{"result":42}}`. An app with 0 current players answers
  `{"response":{"player_count":0,"result":1}}`: `player_count` is sent even though it is 0 (captured 2026-11-03, appid
  4259020, `fixtures/players_zero_2026-11-03.json`). `players` treats any 404 as no match (even with a non-JSON body).
  Other non-retryable statuses (e.g. 403) are rethrown as `SteamHttpError`; 408, 429 and 5xx are retried with backoff
  and, if they persist, fail with `SteamRetryExhaustedError`. None of them is reported as result 42. A 200 whose
  `result` is not 1 is an error carrying that result.
- **GetStoreCategories `type`**: the capture has 5 × type 0 (Game demo, Downloadable Content, Mods), 13 × type 1
  (Single-player, Co-op, …), 46 × type 2 (features, e.g. Additional High-Quality Audio), 8 × type 3 (controller
  support). The group labels are read off those names; Valve does not document them. Every captured category has a
  `type`; one without it (Steam omits defaults) is stored with `type: null` (unit-tested on a capture-derived entry with
  `type` removed).
- **appdetails**: comma-separated `appids` → 400 unless `filters=price_overview`. Without `cc`, currency follows the
  caller's IP. Nonexistent app → `{"<id>": {"success": false}}`. `filters=price_overview` on a free app (Dota 2, 570) →
  `{"570":{"success":true,"data":[]}}`: success with an empty array, not an object (captured 2026-11-03,
  `fixtures/appdetails_free_price_overview_2026-11-03.json`); `details` stores it as-is. The ~200 requests / 5 min limit
  is widely cited and unverified; 429 is retried with backoff, waiting longer when `Retry-After` asks for more than the
  backoff step.

## Unverified (carried forward)

| Item                                                  | Status                                                                                                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review_score` 1 and 2 labels                         | not observed                                                                                                                                                                                            |
| `item_type` 3, app `type` 12                          | seen/assumed, meaning unknown                                                                                                                                                                           |
| `steam_deck_compat_category` names                    | from the reference script's mapping, not checked against store pages                                                                                                                                    |
| `steam_os/frame/machine_compat_category` scales       | unknown                                                                                                                                                                                                 |
| `content_descriptorids` names                         | Valve's standard set from the store UI; no API returns them                                                                                                                                             |
| `elanguage` mapping                                   | partly unverified                                                                                                                                                                                       |
| Query filters beyond `type_filters` / `released_only` | likely exist; untested, not exposed                                                                                                                                                                     |
| GetItems batch ceiling                                | unverified                                                                                                                                                                                              |
| Rate limits (all endpoints)                           | none hit at ~1 req / 5 s, nor by the live suite (22 requests ≥ 3 s apart) or the smoke workflow (9 requests, mostly in parallel); actual limits unknown                                                 |
| GetStoreCategories `type` group labels                | all four values captured; the meanings (store section / player modes / features / controller) are inferred from the names                                                                               |
| Asset CDN 403 for a missing file                      | assumed, not observed: `media` records a CDN 403 as missing like a 404 ("Akamai answers some missing paths with 403"), but only a 200 was seen live; the offline tests use hand-written 403/404 answers |

### Settled 2026-11-03 (moved out of the table above)

| Item                                                | Resolution                                                                                                                                                                                                                         | Evidence                                                                                                                                                                                                                                                                   |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GetNumberOfCurrentPlayers for an app with 0 players | `{"response":{"player_count":0,"result":1}}`: the count is present. The current `players` code already stores it as 0; no change needed. A `result: 1` body without `player_count` is not a known Steam answer and stays an error. | Three obscure released games (appids 4259020, 4259060, 4259180, picked from a Query page with 0 reviews) all answered that body; captured as `fixtures/players_zero_2026-11-03.json`; offline test "real captured 0-player response stores 0"; rechecked by the live suite |
| appdetails `data: []` when `filters` match nothing  | Confirmed: free app + `filters=price_overview` → `success: true, data: []`. Also with comma-separated `appids` (`1145360,570`).                                                                                                    | `fixtures/appdetails_free_price_overview_2026-11-03.json`; offline test "real captured free app with filters=price_overview stores data []"; rechecked by the live suite                                                                                                   |

## swamp runtime fact (found by the live smoke, 2026-11-03)

swamp 20261025.010734.0 validates a method's arguments with the definition's global arguments merged in (defaults
included), and routes `--input` keys by the method schema's shape. Strict (`z.strictObject`) method schemas therefore
rejected every run whose globals were non-empty: the first `live-smoke` run failed 7 of 8 behaviors with
`Method arguments validation failed:
Unrecognized keys: "language", "countryCode"` (only `players`, whose globals are
empty by default, passed). The offline suite calls `execute` directly and could not see it. Every behavior now wraps its
definition in `acceptGlobalArgs` (`extensions/lib/args.ts`): strict method schemas accept the global keys and still
reject anything else. Pinned offline by `extensions/behaviors/steam-store/swamp_args_test.ts`.

## Not implemented (by design, until verified live)

- **Screenshot and trailer URLs** (`include_screenshots` / `include_trailers` return paths, but the download route was
  not verified). Fetch the data via `items` meanwhile.
- **`community_icon`**: a bare hash, not a filename, so the `asset_url_format` route does not apply. The plan listed it
  among `media` asset names; it was left out for this reason.

## Excluded endpoints

- `store.steampowered.com/appreviews/{appid}` — returns 302 to the store front page (broken). The same summary is in
  Query/GetItems `reviews.summary_filtered`.
- SteamSpy — third-party estimates that differ from Steam's numbers; not the storefront API.
