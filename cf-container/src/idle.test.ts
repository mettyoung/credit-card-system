import { test } from "node:test";
import assert from "node:assert/strict";
import { idleExpired, parseDurationMs, shouldSignalStop } from "./idle.ts";

const MIN = 60_000;

test("sleepAfter durations parse like the library's", () => {
  assert.equal(parseDurationMs("30m"), 30 * MIN);
  assert.equal(parseDurationMs("45s"), 45_000);
  assert.equal(parseDurationMs("2h"), 120 * MIN);
  assert.equal(parseDurationMs(90), 90_000);
  assert.throws(() => parseDurationMs("soon"));
});

test("asleep after 30 min with no new request, even if a request is stuck 'in flight'", () => {
  const t0 = Date.parse("2026-11-28T06:35:00Z"); // the cold start that, in Nov, then ran for 27 hours
  assert.equal(idleExpired(t0, t0 + 29 * MIN, 30 * MIN), false);
  assert.equal(idleExpired(t0, t0 + 30 * MIN, 30 * MIN), true);
  assert.equal(idleExpired(t0, t0 + 27 * 60 * MIN, 30 * MIN), true);
});

test("an open tab streaming the timeline keeps it awake: each stream lasts 10 min, then a new request", () => {
  let last = 0;
  for (let t = 0; t <= 120 * MIN; t += MIN) {
    if (t % (10 * MIN) === 0) last = t; // SSE reconnect
    assert.equal(idleExpired(last, t, 30 * MIN), false, `t=${t / MIN}m`);
  }
});

test("once expired, stop is signalled at most once a minute (no alarm spin while the container exits)", () => {
  const t0 = 0, expiredAt = 30 * MIN;
  assert.equal(shouldSignalStop(t0, 0, expiredAt - 1, 30 * MIN), false, "not idle long enough");
  assert.equal(shouldSignalStop(t0, 0, expiredAt, 30 * MIN), true, "first signal");
  assert.equal(shouldSignalStop(t0, expiredAt, expiredAt + 40, 30 * MIN), false, "immediate re-run of the alarm");
  assert.equal(shouldSignalStop(t0, expiredAt, expiredAt + 59_999, 30 * MIN), false);
  assert.equal(shouldSignalStop(t0, expiredAt, expiredAt + 60_000, 30 * MIN), true, "still running a minute later");
  assert.equal(shouldSignalStop(expiredAt + 1, expiredAt, expiredAt + 2 * MIN, 30 * MIN), false, "a new request");
});
