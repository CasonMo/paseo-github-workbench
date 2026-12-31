import type { BoardDatePreset } from "../shared/contracts";

const DAY = 86_400_000;

export type DateIssue = "format" | "order";
export type DateBounds = { from?: number; to?: number; issue?: DateIssue };

function parseDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return;
  return { year, month, day };
}

export function isValidDay(value: string) {
  return !!parseDay(value);
}

export function dateBounds(preset: BoardDatePreset, since: string, until: string, now = Date.now()): DateBounds {
  if (preset === "all") return {};
  if (preset === "today") return { from: new Date(now).setHours(0, 0, 0, 0) };
  if (preset === "24h") return { from: now - DAY };
  if (preset === "7d") return { from: now - 7 * DAY };
  if (preset === "30d") return { from: now - 30 * DAY };
  const start = since.trim();
  const end = until.trim();
  const startDay = start ? parseDay(start) : undefined;
  const endDay = end ? parseDay(end) : undefined;
  if ((start && !startDay) || (end && !endDay)) return { issue: "format" };
  const from = startDay ? new Date(startDay.year, startDay.month - 1, startDay.day).getTime() : undefined;
  const to = endDay ? new Date(endDay.year, endDay.month - 1, endDay.day, 23, 59, 59, 999).getTime() : undefined;
  if (from !== undefined && to !== undefined && from > to) return { from, to, issue: "order" };
  return { from, to };
}

export function withinDateRange(updatedAt: string, bounds: DateBounds) {
  const time = Date.parse(updatedAt);
  if (!Number.isFinite(time)) return true;
  if (bounds.from !== undefined && time < bounds.from) return false;
  if (bounds.to !== undefined && time > bounds.to) return false;
  return true;
}
