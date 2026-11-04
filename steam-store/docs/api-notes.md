# API notes

Distilled from the reference spec at `steamstats/docs/api/` (observed
2026-11-03). None of these Steam store endpoints are documented by Valve; any
of this can change without notice.

## Conventions (Steam service methods)

- Host `https://api.steampowered.com/`, path `/{Interface}/{Method}/v{N}/`.
- GET only (POST → 405). No API key.
- Protobuf-backed methods take one `input_json` parameter (URL-encoded JSON).
  Invalid JSON → 400. **Unknown fields are silently ignored** — an unknown
  `type_filters` key behaves like no filter. The toolkit's method argument
  schemas are strict (`z.strictObject`) for this reason: a typo'd key such as
  `filter:` on `details` or `asset:` on `media` is rejected instead of being
  dropped and silently falling back to the default.
- Payloads are wrapped in `{"response": {...}}`. Default values (false, 0, [])
  are omitted, so every field is optional.
- 64-bit integers (prices in cents) arrive as JSON strings.

## Endpoints in the toolkit

| Behavior | Endpoint | Verification |
|---|---|---|
| `catalog` | `IStoreQueryService/Query/v1` | schema-verified on a captured page; paging and sort stability observed live by the reference project |
| `taglist` | `IStoreService/GetTagList/v1` | schema-verified on captured full and empty (`have_version_hash`) responses |
| `items` | `IStoreBrowseService/GetItems/v1` | schema-verified on a capture covering all five ID kinds plus a nonexistent appid |
| `media` | CDN `shared.akamai.steamstatic.com/store_item_assets/` + `asset_url_format` | URL construction verified live (Hades `header.jpg` → 200); unit-tested against a stub |
| `categories` | `IStoreBrowseService/GetStoreCategories/v1` | schema-verified on a capture (72 categories; all four `type` values 0–3 occur) |
| `players` | `ISteamUserStats/GetNumberOfCurrentPlayers/v1` | schema-verified on captured 200 and 404 responses |
| `details` | `store.steampowered.com/api/appdetails` | schema-verified on captured success and `success: false` responses |

No behavior has been smoke-tested end to end through `swamp` against the live
API yet (plan step 8, opt-in).

## Behaviour worth knowing

- **Query `sort`**: omitted = random order per request (paging skips and
  repeats); 1 = same set, order varies; 2 = stable, appid ascending; 4 =
  stable, roughly newest first; 3 and 5–13 unstable. None sorts by review count.
- **Query `count`** is clamped to 1000. `start` past the end → 200 with
  `count: 0` and no `ids` / `store_items`.
- **Query `include_videos`** returned the same total as no filter: probably not
  a recognised key. Exposed, documented as a no-op.
- **Omitting `data_request`** returns `metadata` + `ids` only; `{}` returns base
  fields.
- **GetTagList** without `language` returns `{"response": {}}` — identical to
  the "unchanged" answer for a matching `have_version_hash`. `taglist` always
  sends `language` and only offers a hash cached for the same language.
- **GetItems**: nonexistent appid → `success: 15`, `appid: 0`, empty name.
  Order matches the request. 100 IDs per call verified, 250 seen, ceiling
  unverified; chunked at 100.
- **Tag items** (`{"tagid": N}`) return `asset_url_format: ""`; `media` reports
  them as having no assets.
- **players**: nonexistent appid → HTTP 404 `{"response":{"result":42}}`.
  `players` treats any 404 as no match (even with a non-JSON body). Other
  non-retryable statuses (e.g. 403) are rethrown as `SteamHttpError`; 408, 429
  and 5xx are retried with backoff and, if they persist, fail with
  `SteamRetryExhaustedError`. None of them is reported as result 42. A 200
  whose `result` is not 1 is an error carrying that result.
- **GetStoreCategories `type`**: the capture has 5 × type 0 (Game demo,
  Downloadable Content, Mods), 13 × type 1 (Single-player, Co-op, …), 46 ×
  type 2 (features, e.g. Additional High-Quality Audio), 8 × type 3
  (controller support). The group labels are read off those names; Valve does
  not document them. Every captured category has a `type`; one without it
  (Steam omits defaults) is stored with `type: null` (unit-tested on a
  capture-derived entry with `type` removed).
- **appdetails**: comma-separated `appids` → 400 unless `filters=price_overview`.
  Without `cc`, currency follows the caller's IP. Nonexistent app →
  `{"<id>": {"success": false}}`. The ~200 requests / 5 min limit is widely cited
  and unverified; 429 is retried with backoff, waiting longer when
  `Retry-After` asks for more than the backoff step.

## Unverified (carried forward)

| Item | Status |
|---|---|
| `review_score` 1 and 2 labels | not observed |
| `item_type` 3, app `type` 12 | seen/assumed, meaning unknown |
| `steam_deck_compat_category` names | from the reference script's mapping, not checked against store pages |
| `steam_os/frame/machine_compat_category` scales | unknown |
| `content_descriptorids` names | Valve's standard set from the store UI; no API returns them |
| `elanguage` mapping | partly unverified |
| Query filters beyond `type_filters` / `released_only` | likely exist; untested, not exposed |
| GetItems batch ceiling | unverified |
| Rate limits (all endpoints) | none hit at ~1 req / 5 s; actual limits unknown |
| GetNumberOfCurrentPlayers for an app with 0 players | not captured. Defaults are omitted, so it may answer `{"response":{"result":1}}` with no `player_count`; `players` currently throws on that (pinned by a test marked as a guess). Capture before changing. |
| appdetails `data: []` when `filters` match nothing | reported, not captured; `details` stores whatever `data` arrives, and its test on `[]` uses a hand-written body |
| GetStoreCategories `type` group labels | all four values captured; the meanings (store section / player modes / features / controller) are inferred from the names |

## Not implemented (by design, until verified live)

- **Screenshot and trailer URLs** (`include_screenshots` / `include_trailers`
  return paths, but the download route was not verified). Fetch the data via
  `items` meanwhile.
- **`community_icon`**: a bare hash, not a filename, so the `asset_url_format`
  route does not apply. The plan listed it among `media` asset names; it was
  left out for this reason.

## Excluded endpoints

- `store.steampowered.com/appreviews/{appid}` — returns 302 to the store front
  page (broken). The same summary is in Query/GetItems `reviews.summary_filtered`.
- SteamSpy — third-party estimates that differ from Steam's numbers; not the
  storefront API.
