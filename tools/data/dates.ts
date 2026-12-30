/**
 * Dates in tables as people write them: "2026-12-30", "30.12.2026", "30/12/2026 14:05" (unit-tested). "03/04/2026" is the third
 * of April or the fourth of March, so the other dates of the column decide.
 */
const YEAR_FIRST = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?:[T ]+(\d{1,2}):(\d\d)(?::(\d\d)(?:\.\d+)?)?)?$/;
const YEAR_LAST = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})(?:[T ,]+(\d{1,2}):(\d\d)(?::(\d\d))?)?$/;

/** A time without a zone in milliseconds; dates that don't exist give null. */
function time(y: number, m: number, d: number, rest: (string | undefined)[]): number | null {
  const [h, min, s] = rest.map((x) => Number(x ?? 0));
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || h! > 23 || min! > 59 || s! > 59) return null;
  return date.getTime() + (h! * 3600 + min! * 60 + s!) * 1000;
}

export type DateReader = (s: string) => number | null;

/**
 * A reader for a column, or null when its filled cells aren't all dates. With dots the day comes first; with slashes and
 * dashes a number above 12 tells, and when none does, `monthFirst` (left out: the column isn't read).
 */
export function dateReader(cells: readonly string[], monthFirst?: boolean): DateReader | null {
  let dayFirst = false;
  let monthLeads = false;
  let unclear = false;
  let any = false;
  for (const cell of cells) {
    const t = cell.trim();
    if (!t) continue;
    any = true;
    if (YEAR_FIRST.test(t)) continue;
    const m = YEAR_LAST.exec(t);
    if (!m) return null;
    if (m[2] === ".") continue;
    if (Number(m[1]) > 12) dayFirst = true;
    else if (Number(m[3]) > 12) monthLeads = true;
    else if (m[1] !== m[3]) unclear = true;
  }
  if (!any || (dayFirst && monthLeads) || (unclear && !dayFirst && !monthLeads && monthFirst === undefined)) return null;
  const swap = monthLeads || (!dayFirst && !!monthFirst);
  const read: DateReader = (s) => {
    const t = s.trim();
    const a = YEAR_FIRST.exec(t);
    if (a) return time(Number(a[1]), Number(a[3]), Number(a[4]), a.slice(5));
    const b = YEAR_LAST.exec(t);
    if (!b) return null;
    const [x, y] = [Number(b[1]), Number(b[3])];
    return swap && b[2] !== "." ? time(Number(b[4]), x, y, b.slice(5)) : time(Number(b[4]), y, x, b.slice(5));
  };
  for (const cell of cells) if (cell.trim() && read(cell) === null) return null;
  return read;
}

/** Whether 03/04 is the fourth of March for readers of a language. */
export const monthFirst = (locale: string): boolean => locale === "en";

export const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
