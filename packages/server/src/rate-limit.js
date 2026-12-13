/**
 * A simple in-memory fixed-window rate limiter, per key (the client IP). It is per process, which is
 * enough for the phone page and job creation on one server; it is not shared between replicas.
 */
const MAX_KEYS = 10000;

/**
 * @param {{ limit: number, windowMs?: number, now?: () => number }} options
 */
export function createRateLimiter({ limit, windowMs = 60 * 1000, now = () => Date.now() }) {
  /** @type {Map<string, { count: number, start: number }>} */
  const windows = new Map();

  function sweep(t) {
    for (const [key, entry] of windows) {
      if (t - entry.start >= windowMs) windows.delete(key);
    }
  }

  return {
    limit,
    /**
     * Counts one request for `key`.
     * @param {string} key
     * @returns {{ ok: true } | { ok: false, retryAfterSeconds: number }}
     */
    hit(key) {
      const t = now();
      let entry = windows.get(key);
      if (!entry || t - entry.start >= windowMs) {
        if (windows.size >= MAX_KEYS) sweep(t);
        entry = { count: 0, start: t };
        windows.set(key, entry);
      }
      entry.count += 1;
      if (entry.count > limit) {
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.start + windowMs - t) / 1000)) };
      }
      return { ok: true };
    },
  };
}
