# @aaddrick/steam-store

A read-only [swamp](https://swamp.club) toolkit over the Steam storefront Web API. One behavior per endpoint, every
documented parameter exposed, no use-case opinions in the code. No API key is needed.

| Type                               | Endpoint                                    | Method(s)                                                |
| ---------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| `@aaddrick/steam-store/catalog`    | `IStoreQueryService/Query`                  | `query` (one page), `scan` (resumable full sweep)        |
| `@aaddrick/steam-store/taglist`    | `IStoreService/GetTagList`                  | `sync` (cached by version hash)                          |
| `@aaddrick/steam-store/items`      | `IStoreBrowseService/GetItems`              | `get` (appid / packageid / bundleid / tagid / creatorid) |
| `@aaddrick/steam-store/media`      | store-item asset CDN                        | `download` (header, capsules, library art)               |
| `@aaddrick/steam-store/categories` | `IStoreBrowseService/GetStoreCategories`    | `sync`                                                   |
| `@aaddrick/steam-store/players`    | `ISteamUserStats/GetNumberOfCurrentPlayers` | `get`                                                    |
| `@aaddrick/steam-store/details`    | `store.steampowered.com/api/appdetails`     | `get`                                                    |
| `@aaddrick/steam-store/select`     | stored data (no requests)                   | `select` (CEL selector, tag groups, sort, CSV)           |

Report: `@aaddrick/steam-store/rows-summary` (default on `select`) — row count plus histograms over categorical row
fields.

The endpoints are undocumented by Valve and may change. Observed behaviour and everything still unverified is in
[docs/api-notes.md](docs/api-notes.md).

## Usage

```sh
# One page of released games, with reviews
swamp behavior create @aaddrick/steam-store/catalog games
swamp behavior run @aaddrick/steam-store/catalog query games \
  --input count=10 --input releasedOnly=true \
  --input 'typeFilters={"include_games":true}' --input 'dataRequest={"include_reviews":true}'

# Look up specific items
swamp behavior create @aaddrick/steam-store/items lookup
swamp behavior run @aaddrick/steam-store/items get lookup \
  --input 'ids=[{"appid":1145360},{"bundleid":61368}]' --input 'dataRequest={"include_basic_info":true}'

# Download header images. Every image is held in memory until the last one is fetched (so a failed run writes
# nothing), and `maxIds` (default 100) caps the ids per run; raise it with --input maxIds=N or split larger jobs.
swamp behavior create @aaddrick/steam-store/media art
swamp behavior run @aaddrick/steam-store/media download art \
  --input 'ids=[{"appid":1145360}]' --input 'assets=["header","library_capsule"]'
```

Check exact flags with `swamp help behavior run`; argument schemas are in `swamp behavior type describe <type> --json`.

### `catalog.scan`

Sweeps every page into `page-0000`, `page-0001`, … resources plus a `scan-meta` marker
(`{paramsHash, pages, complete, …}`). Items are deduped by appid and `success != 1` items are dropped (counts kept per
page). A failed sweep keeps its finished pages; resume with `fromPage=<scan-meta.pages>` and the same parameters. A
completed scan deletes leftover pages from an earlier, longer one. Default `dataRequest` (reviews, basic info, 20 tags,
purchase options, release, platforms) is ~2.9 MB per 1000-item page, ~400 MB for ~136k released games.

### `select` rows

`select` flattens each stored item into a row and evaluates a CEL `selector` against it. Fields:
`itemType id appid name type isFree isEarlyAccess
reviewScore reviewScoreLabel reviewCount percentPositive tagids tagNames
contentDescriptorids priceCents originalPriceCents discountPct price
originalPrice releaseTimestamp releaseDate developers publishers deckCompat
deckCompatLabel windows mac linux shortDescription url`,
plus one boolean and one `<group>Tags` list per `tagGroups` entry.

Fields the API did not return are `null` (never a made-up `0`). CEL cannot compare `null` with a number, so guard with
`x != null && …` or set `onError: exclude`.

The CSV is RFC 4180 (CRLF line endings; cells with commas, quotes or line breaks are quoted). Game, developer and tag
names are third-party text, so a text cell that starts with `=`, `+`, `-`, `@`, a tab or a CR gets a leading `'` to stop
spreadsheets running it as a formula (OWASP CSV injection). Number cells such as `-5` are left alone, and the `rows`
resource keeps the values as returned.

## Example: Overwhelmingly Positive games with few reviews

`workflows/workflow-find-op-games.yaml` rebuilds the original `steamstats` script on the toolkit. Its criteria are data
in the YAML, not code:

```yaml
selector: >-
  reviewScore == 9 && reviewCount < ${{ inputs.maxReviews }} && !sexual
  && !(3 in contentDescriptorids || 4 in contentDescriptorids)
tagGroups:
  sexual: [12095, 9130] # Sexual Content, Hentai (tag IDs, so any language works)
  nonGame: [8013, 87, 13906, …] # reported as non_game_tags, not filtered
sortBy: [[percentPositive, desc], [reviewCount, desc]]
```

```sh
swamp workflow run @aaddrick/steam-store/find-op-games --input maxReviews=2000   # ~15 minutes, ~136 requests
```

Jobs: `taglist.sync` and `catalog.scan` in parallel → `select.select` → an `assert` gate that re-checks every output row
rather than trusting the step's status. The CSV uses the original 18-column layout. Change the selector, tag groups or
columns to ask a different question; no code changes are needed.

## Bundled workflows

Installing the extension also installs two workflows:

- `@aaddrick/steam-store/find-op-games`: the example above.
- `@aaddrick/steam-store/live-smoke`: runs every behavior method once against the live Steam API (keyless, read-only, 9
  requests), then an `assert` gate re-checks each stored output. Run it after installing to confirm the extension works
  against today's API. Its behavior instances are all named `smoke-*`.

```sh
swamp workflow run @aaddrick/steam-store/live-smoke
```

## Development

```sh
~/.swamp/deno/deno task test   # no network, no env access
~/.swamp/deno/deno run --allow-read=. --allow-write=. --allow-run tools/mutation-ledger.ts
swamp workflow validate @aaddrick/steam-store/find-op-games

# Opt-in, against the LIVE Steam API (keyless, read-only)
~/.swamp/deno/deno task test:live   # contract + drift suite, ~22 requests, ~95 s
swamp workflow run @aaddrick/steam-store/live-smoke   # every behavior method once through swamp, then an assert gate
```

See [docs/testing-methodology.md](docs/testing-methodology.md) for the test rules, the mutation ledger and the live
tests.

## License

MIT
