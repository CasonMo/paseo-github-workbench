const assert = require("node:assert/strict");
const { test } = require("node:test");
const { dateBounds, withinDateRange, isValidDay } = require("../client/date-range.ts");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date(2026, 11, 31, 15, 30, 0).getTime();
const iso = (...args) => new Date(...args).toISOString();

test("presets use rolling windows and today starts at local midnight", () => {
  assert.deepEqual(dateBounds("today", "", "", now), { from: new Date(2026, 11, 31).getTime() });
  assert.deepEqual(dateBounds("24h", "", "", now), { from: now - DAY });
  assert.deepEqual(dateBounds("7d", "", "", now), { from: now - 7 * DAY });
  assert.deepEqual(dateBounds("30d", "", "", now), { from: now - 30 * DAY });
  assert.deepEqual(dateBounds("all", "", "", now), {});
  assert.equal(withinDateRange(new Date(now - 30 * DAY + 1).toISOString(), dateBounds("30d", "", "", now)), true);
  assert.equal(withinDateRange(new Date(now - 30 * DAY - 1).toISOString(), dateBounds("30d", "", "", now)), false);
});

test("custom ranges cover whole local days and reject invalid input", () => {
  const empty = dateBounds("custom", "", "", now);
  assert.equal(empty.from, undefined);
  assert.equal(empty.to, undefined);
  const openEnd = dateBounds("custom", "2026-12-01", "", now);
  assert.equal(openEnd.from, new Date(2026, 11, 1).getTime());
  assert.equal(openEnd.to, undefined);
  const openStart = dateBounds("custom", "", "2026-12-15", now);
  assert.equal(openStart.from, undefined);
  assert.equal(openStart.to, new Date(2026, 11, 15, 23, 59, 59, 999).getTime());
  const bounds = dateBounds("custom", "2026-12-01", "2026-12-15", now);
  assert.equal(withinDateRange(iso(2026, 11, 1, 0, 0, 0, 0), bounds), true);
  assert.equal(withinDateRange(iso(2026, 10, 30, 23, 59, 59, 999), bounds), false);
  assert.equal(withinDateRange(iso(2026, 11, 15, 23, 59, 59, 999), bounds), true);
  assert.equal(withinDateRange(iso(2026, 11, 16, 0, 0, 0, 1), bounds), false);
  for (const bad of ["2026-1-1", "2026-02-30", "2026-13-01", "abcd-ef-gh", "2026-12-01x"]) {
    for (const bounds of [dateBounds("custom", bad, "", now), dateBounds("custom", "", bad, now)]) {
      assert.equal(bounds.issue, "format");
      assert.equal(bounds.from, undefined);
      assert.equal(bounds.to, undefined);
    }
  }
  assert.equal(dateBounds("custom", "2026-12-16", "2026-12-15", now).issue, "order");
});

test("unknown timestamps stay visible under every range", () => {
  const bounds = dateBounds("today", "", "", now);
  assert.equal(withinDateRange("", bounds), true);
  assert.equal(withinDateRange("not-a-date", bounds), true);
});

test("day validation rejects malformed and rolled-over dates", () => {
  assert.equal(isValidDay("2026-12-31"), true);
  for (const bad of ["", "2026-12-1", "2026-02-30", "2026-13-01", "abcd-ef-gh", "2026-12-01x"]) {
    assert.equal(isValidDay(bad), false, bad);
  }
});
