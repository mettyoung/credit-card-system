/**
 * When should the container go to sleep?
 *
 * @cloudflare/containers (0.3.7) stops the container after `sleepAfter` only while its count of in-flight requests is
 * zero, and it decrements that count when the proxied response body has been fully piped to the client. When a
 * client disconnects during a cold start (bots give up after ~30 s; a cold start takes ~30 s or more), the Durable
 * Object still gets the container's response but nobody ever reads it, the pipe never finishes, the count sticks at 1,
 * and the container is never stopped. In November that kept the 4 GiB container awake ~20 h a day on a handful of
 * requests (e.g. 28 Nov: woken by one GET / at 14:35 SGT, still running at 17:27 SGT the next day).
 *
 * So the rule used instead: sleep when no NEW request has arrived for `sleepAfter`, whatever is still "in flight".
 * Nothing the app does legitimately holds one request open that long: the live timeline (SSE) ends after 10 minutes
 * and the browser opens a new one, which counts as a new request.
 */
export function idleExpired(lastRequestAt: number, now: number, sleepAfterMs: number): boolean {
  return now - lastRequestAt >= sleepAfterMs;
}

/** "30m" / "2h" / "45s" / plain seconds -> milliseconds (the same forms sleepAfter accepts). */
export function parseDurationMs(value: string | number): number {
  if (typeof value === "number") return value * 1000;
  const m = /^(\d+)\s*([smh]?)$/.exec(value.trim());
  if (!m) throw new Error(`unparseable duration: ${value}`);
  const n = Number(m[1]);
  return n * ({ s: 1000, m: 60_000, h: 3_600_000, "": 1000 } as const)[m[2] as "s" | "m" | "h" | ""];
}
