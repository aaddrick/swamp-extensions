# @aaddrick/site

One swamp behavior per website, used as the only way to reach that site.

| Need | How |
|---|---|
| One request at a time per site | swamp's per-behavior lock; one behavior per site |
| Spacing across runs | `throttle` resource; every request waits `minIntervalMs` after the last |
| Cache, binary-safe | `body` file data (raw bytes) + `response` record; text bodies also inline as `text` |
| Retries | 408, 429, 5xx and network errors, `retryDelaysMs` backoff or `Retry-After`, whichever is longer; a `Retry-After` over 30 s starts the cool-down instead of holding the lock |
| Cool-down | after retries run out (blocked or down, treated the same), on a long `Retry-After`, or on the third 403 in a row (a success resets the count), the site enters `cooling`; swamp refuses `fetch`/`turn` until `reopen` (allowed once `cooldownMs` or `Retry-After` has passed, whichever is later, or with `force=true`; under `swamp serve` a trigger tries it every five minutes). After a 403 cool-down the next 403 cools it again, until a success or a forced `reopen` |
| Redirects | followed only within `hosts`; each hop waits its turn |
| Other tools | `turn` waits for the next slot and records a request made outside swamp (e.g. yt-dlp); with `retry` it gives that request the same waits and cool-down |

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
- `turn {note?, retry?, why?}`: pace and record an external request. When try number `retry` got no answer, call it
  again with `retry` 1, 2, ...: it waits `retryDelaysMs` in turn, then starts the cool-down and fails.
- `forget {urls}`: delete the cached copies of these addresses. Makes no request, and works while cooling.
- `cool {reason, minMs?}` / `reopen {force?}`: the cool-down, normally driven by `fetch` itself.

## Tests

`deno task test` (offline). The cache key normalization is adapted from `@svendowideit/web-cache` (MIT).
