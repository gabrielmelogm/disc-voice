// Limits and caches for the routes that talk to the private bucket
// (/download/* and /api/update/*): without them every request costs an S3 call
// and mints a signed link.
//
// Both live in the server's memory, so on Vercel they hold per instance: a
// rate limit rule in the Vercel Firewall is the global limit, and this is the
// floor that also covers the Docker image.

const WINDOW_MS = 60_000;
/** Requests per client IP per minute on each limited route. */
const MAX_PER_WINDOW = 30;
/** Above this many tracked clients, expired windows are dropped. */
const PRUNE_AT = 10_000;

const windows = new Map<string, { start: number; count: number }>();

/**
 * The client's IP. Vercel sets x-real-ip and overwrites x-forwarded-for with
 * the address it saw, so a client cannot pick its own key there.
 */
export function clientIp(headers: Headers): string {
  return headers.get("x-real-ip")?.trim()
    || headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown";
}

/** Counts a request; returns the seconds to wait when over the limit. */
export function hit(route: string, ip: string, now = Date.now()): number | null {
  if (windows.size >= PRUNE_AT) {
    for (const [key, window] of windows) if (now - window.start >= WINDOW_MS) windows.delete(key);
  }
  const key = `${route} ${ip}`;
  let window = windows.get(key);
  if (!window || now - window.start >= WINDOW_MS) {
    window = { start: now, count: 0 };
    windows.set(key, window);
  }
  if (window.count >= MAX_PER_WINDOW) return Math.max(1, Math.ceil((window.start + WINDOW_MS - now) / 1000));
  window.count++;
  return null;
}

/** Runs the handler unless the client went over the route's limit (429). */
export async function limited(route: string, request: Request, handler: () => Promise<Response> | Response): Promise<Response> {
  const wait = hit(route, clientIp(request.headers));
  if (wait !== null) {
    return new Response("Too many requests", {
      status: 429,
      headers: { "Retry-After": String(wait), "Cache-Control": "no-store" },
    });
  }
  return handler();
}

/**
 * Memoizes an async lookup for `ttlMs`, sharing one in-flight call per key, so
 * a burst of requests reads the bucket once.
 */
export function cached<T>(ttlMs: number, load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return key => {
    const now = Date.now();
    const entry = entries.get(key);
    if (entry && now - entry.at < ttlMs) return entry.value;
    const value = load(key);
    entries.set(key, { at: now, value });
    // A failed lookup is not kept.
    value.catch(() => entries.delete(key));
    return value;
  };
}
