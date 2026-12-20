/**
 * Cache keys for URLs.
 *
 * `normalizeUrl` and the key shape are adapted from @svendowideit/web-cache
 * (MIT, https://github.com/svendowideit/swamp-extensions), so two spellings of
 * one URL share a cache entry. The hash here is SHA-256 rather than FNV-1a.
 */

/**
 * Canonical form of a URL: lower-case scheme and host, no default port, no
 * fragment, query parameters sorted. Unparseable input is returned unchanged.
 */
export function normalizeUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  u.protocol = u.protocol.toLowerCase();
  u.hostname = u.hostname.toLowerCase();
  if (u.protocol === "http:" && u.port === "80") u.port = "";
  if (u.protocol === "https:" && u.port === "443") u.port = "";
  u.hash = "";
  const entries = [...u.searchParams.entries()].sort((a, b) =>
    a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
  );
  const sp = new URLSearchParams();
  for (const [k, v] of entries) sp.append(k, v);
  u.search = sp.toString();
  return u.toString();
}

/** SHA-256 hex of bytes. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A data-name-safe key for a URL: a readable slug of the normalized URL plus
 * the first 16 hex digits of its SHA-256, so the key depends only on the URL.
 */
export async function cacheKey(url: string): Promise<string> {
  const normalized = normalizeUrl(url);
  const slug = normalized.replace(/^https?:\/\//, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const hash = (await sha256Hex(new TextEncoder().encode(normalized))).slice(0, 16);
  return `${slug}-${hash}`;
}
