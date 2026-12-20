# @aaddrick/site

One swamp behavior per website, used as the only way to reach that site.

| Need | How |
|---|---|
| One request at a time per site | swamp's per-behavior lock; one behavior per site |
| Spacing across runs | `throttle` resource; every request waits `minIntervalMs` after the last |
| Cache, binary-safe | `body` file data (raw bytes) + `response` record; text bodies also inline as `text` |
| Retries | 408, 429, 5xx and network errors, `retryDelaysMs` backoff or `Retry-After`, whichever is longer |
| Cool-down | after retries run out on 429/503 the site enters `cooling`; swamp refuses `fetch`/`turn` until `reopen` (allowed once `cooldownMs` has passed, or with `force=true`; a timer runs it under `swamp serve`) |
| Other tools | `turn` waits for the next slot and records a request made outside swamp (e.g. yt-dlp) |

## Create one per site

```bash
swamp behavior create @aaddrick/site site-bitmidi \
  --global-arg 'hosts=["bitmidi.com"]' --global-arg minIntervalMs=3000 \
  --global-arg maxAgeMs=604800000 --global-arg 'userAgent=my-tool/1.0'
swamp behavior run site-bitmidi fetch --input url='https://bitmidi.com/api/midi/search?q=mario'
```

From another behavior: `context.runModel({ definition: "site-bitmidi", method: "fetch", arguments: { url } })`.
The result's `response` attributes carry `status`, `ok`, `contentType`, `sha256`, `text` (when textual) and
`bodyData`, the name of the `body` file holding the raw bytes.

## Methods

- `fetch {url, maxAgeMs?, refresh?}`: from the cache when fresh (`maxAgeMs` 0 = never expires), otherwise a polite GET.
  Non-2xx statuses other than retryable ones are recorded (`ok: false`) and not cached as bodies.
- `turn {note?}`: pace and record an external request.
- `cool {reason}` / `reopen {force?}`: the cool-down, normally driven by `fetch` itself.

## Tests

`deno task test` (offline). The cache key normalization is adapted from `@svendowideit/web-cache` (MIT).
