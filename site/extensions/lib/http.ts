/** Small, pure HTTP helpers for the site behavior. */

/** Statuses that mean "the site wants us to slow down": these start a cool-down once retries run out. */
export function isSlowDown(status: number): boolean {
  return status === 429 || status === 503;
}

/** Statuses worth retrying: request timeout, slow-down, and server errors. */
export function isRetryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Parse a `Retry-After` header into milliseconds. RFC 9110 allows either
 * delay-seconds or an HTTP-date. Returns `undefined` when absent or invalid.
 */
export function parseRetryAfter(header: string | null, now: number = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Whether a content type is text we can safely decode and return inline. */
export function isTextual(contentType: string | null): boolean {
  if (!contentType) return false;
  const ct = contentType.toLowerCase();
  return ct.startsWith("text/") || ct.includes("json") || ct.includes("xml") || ct.includes("javascript");
}

/** Whether `url`'s host is one of `hosts` or a subdomain of one. */
export function hostAllowed(url: string, hosts: string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((h) => {
    const want = h.toLowerCase();
    return host === want || host.endsWith(`.${want}`);
  });
}

/** How long to wait before the next try: the larger of our backoff and the site's Retry-After. */
export function backoffMs(attempt: number, delays: number[], retryAfterMs?: number): number {
  const ours = delays[Math.min(attempt, delays.length - 1)] ?? 0;
  return Math.max(ours, retryAfterMs ?? 0);
}
