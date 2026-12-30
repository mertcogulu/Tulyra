/**
 * The VTIMEZONE part of calendar files (RFC 5545), made from the browser's own time zone data (unit-tested). Repeating
 * events need it: written in UTC they move by an hour when the clocks change, and may fall on another day of the month.
 */
import { offsetMinutes } from "./timezone";

const MIN = 60_000;
const DAY = 86_400_000;
/** Clock changes are looked up for this many years; regular ones go on by rule. */
const YEARS = 12;

interface Change {
  /** The clock before the change, as if it were UTC. */
  local: Date;
  from: number;
  to: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const wallStamp = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
const offsetText = (m: number) => `${m < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(m) / 60))}${pad(Math.abs(m) % 60)}`;

function changes(zone: string, year: number): Change[] {
  const out: Change[] = [];
  let at = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + YEARS, 0, 1);
  let from = offsetMinutes(zone, at);
  while (at < end) {
    const next = Math.min(at + 7 * DAY, end);
    if (offsetMinutes(zone, next) === from) {
      at = next;
      continue;
    }
    let [lo, hi] = [at, next];
    while (hi - lo > MIN) {
      const mid = lo + Math.floor((hi - lo) / 2 / MIN) * MIN;
      if (offsetMinutes(zone, mid) === from) lo = mid;
      else hi = mid;
    }
    const to = offsetMinutes(zone, hi);
    out.push({ local: new Date(hi + from * MIN), from, to });
    from = to;
    at = hi;
  }
  return out;
}

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** "-1SU" for the last Sunday of a month, "2SU" for the second, when all the changes agree on it. */
function rule(list: Change[]): string | null {
  const first = list[0]!;
  const day = first.local.getUTCDay();
  const month = first.local.getUTCMonth();
  const time = first.local.getTime() % DAY;
  if (!list.every((c) => c.from === first.from && c.to === first.to && c.local.getUTCDay() === day && c.local.getUTCMonth() === month && c.local.getTime() % DAY === time)) return null;
  const nth = Math.ceil(first.local.getUTCDate() / 7);
  const last = list.every((c) => new Date(c.local.getTime() + 7 * DAY).getUTCMonth() !== month);
  if (!last && !list.every((c) => Math.ceil(c.local.getUTCDate() / 7) === nth)) return null;
  return `FREQ=YEARLY;BYMONTH=${month + 1};BYDAY=${last ? -1 : nth}${DAYS[day]}`;
}

const made = new Map<string, string[]>();

/** The lines that describe a zone from the start of a year on. */
export function vtimezone(zone: string, year: number): string[] {
  const key = `${zone}|${year}`;
  const known = made.get(key);
  if (known) return known;
  const list = changes(zone, year);
  const part = (start: string, from: number, to: number, summer: boolean, repeat?: string | null) => {
    const kind = summer ? "DAYLIGHT" : "STANDARD";
    return [`BEGIN:${kind}`, `DTSTART:${start}`, `TZOFFSETFROM:${offsetText(from)}`, `TZOFFSETTO:${offsetText(to)}`, `TZNAME:${offsetText(to)}`, ...(repeat ? [`RRULE:${repeat}`] : []), `END:${kind}`];
  };
  const initial = list.length ? list[0]!.from : offsetMinutes(zone, Date.UTC(year, 0, 1));
  const lines = ["BEGIN:VTIMEZONE", `TZID:${zone}`, ...part("19700101T000000", initial, initial, list.length > 1 && list[0]!.to < initial)];
  // Two changes every year, the same ones: by rule, without an end. Anything else is listed.
  const halves = [list.filter((_, i) => i % 2 === 0), list.filter((_, i) => i % 2 === 1)];
  const rules = list.length === 2 * YEARS ? halves.map(rule) : [null];
  if (rules.every((r) => r !== null)) halves.forEach((h, i) => lines.push(...part(wallStamp(h[0]!.local), h[0]!.from, h[0]!.to, h[0]!.to > h[0]!.from, rules[i])));
  else list.forEach((c, i) => lines.push(...part(wallStamp(c.local), c.from, c.to, c.to > c.from && i < list.length - 1)));
  lines.push("END:VTIMEZONE");
  if (made.size > 50) made.clear();
  made.set(key, lines);
  return lines;
}
