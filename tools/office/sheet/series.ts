/** Series continued from a few cells: numbers, dates, times, months, weekdays and text ending or starting with a number. Own code, unit-tested. */
import { asNumber } from "../xlsx";

/** A cell of a filled line: its new contents, or the source cell it repeats. */
export type Filled = { raw: string } | { copy: number };

const LANGS = ["en", "tr", "ru"];
let lists: { lang: string; names: string[] }[] | undefined;
/** Names of months and weekdays, long and short, in the site's languages. */
function nameLists() {
  lists ??= LANGS.flatMap((lang) =>
    (["long", "short"] as const).flatMap((width) => {
      const month = new Intl.DateTimeFormat(lang, { month: width, timeZone: "UTC" });
      const day = new Intl.DateTimeFormat(lang, { weekday: width, timeZone: "UTC" });
      return [
        { lang, names: Array.from({ length: 12 }, (_, i) => month.format(Date.UTC(2024, i, 1))) },
        // 1 January 2024 was a Monday.
        { lang, names: Array.from({ length: 7 }, (_, i) => day.format(Date.UTC(2024, 0, 1 + i))) },
      ];
    }),
  );
  return lists;
}

const mod = (n: number, m: number) => ((n % m) + m) % m;

/** The step between values that are evenly spaced; for a single one, `alone`. */
function stepOf(values: number[], alone: number): number | null {
  if (values.length === 1) return alone;
  const step = values[1]! - values[0]!;
  return values.every((v, i) => i === 0 || Math.abs(v - values[i - 1]! - step) <= 1e-9 * Math.max(1, Math.abs(v), Math.abs(step))) ? step : null;
}

/** The value `i` places after the first one, by the series the source cells make; null when they make none. */
type Rule = (i: number) => string;

function numbers(source: string[]): Rule | null {
  const v = source.map((s) => asNumber(s));
  // One number alone is repeated, as in Excel.
  if (v.length < 2 || v.some((n) => n === null)) return null;
  const n = v as number[];
  let step = stepOf(n, 0);
  let first = n[0]!;
  if (step === null) {
    // Unevenly spaced: the straight line nearest to them, as Excel does.
    const mid = (n.length - 1) / 2;
    const mean = n.reduce((a, x) => a + x, 0) / n.length;
    step = n.reduce((a, x, i) => a + (i - mid) * (x - mean), 0) / n.reduce((a, _, i) => a + (i - mid) ** 2, 0);
    first = mean - step * mid;
  }
  if (!Number.isFinite(first) || !Number.isFinite(step)) return null;
  const by = step;
  // Adding up 0.1s must not show their rounding errors: what is lost is measured by the largest number at hand.
  return (i) => {
    const x = first + by * i;
    const scale = Math.max(Math.abs(first), Math.abs(by * i));
    const digits = scale > 0 ? 13 - Math.floor(Math.log10(scale)) : 0;
    return String(Number(x.toFixed(Math.min(100, Math.max(0, digits)))) + 0);
  };
}

const DATE = /^(\d{4})-(\d\d)-(\d\d)((?: \d\d:\d\d(?::\d\d)?)?)$/;
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function dates(source: string[]): Rule | null {
  const m = source.map((s) => DATE.exec(s));
  if (m.some((x) => !x || x[4] !== m[0]![4])) return null;
  const parts = m.map((x) => ({ y: Number(x![1]), m: Number(x![2]) - 1, d: Number(x![3]) }));
  const time = m[0]![4]!;
  const lastDay = (y: number, mon: number) => new Date(Date.UTC(y, mon + 1, 0)).getUTCDate();
  if (parts.some((p) => p.y < 1900 || p.m > 11 || p.m < 0 || p.d < 1 || p.d > lastDay(p.y, p.m))) return null;
  const write = (t: number) => {
    const d = new Date(t);
    const y = d.getUTCFullYear();
    // Outside the dates spreadsheets have.
    return y >= 1900 && y <= 9999 ? `${pad(y, 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}${time}` : "";
  };
  if (parts.length > 1) {
    // The same day of every so many months, or their last days.
    const months = stepOf(parts.map((p) => p.y * 12 + p.m), 0);
    const ends = parts.every((p) => p.d === lastDay(p.y, p.m));
    if (months && (ends || parts.every((p) => p.d === parts[0]!.d))) {
      const start = parts[0]!.y * 12 + parts[0]!.m;
      return (i) => {
        const at = start + months * i;
        const [y, mon] = [Math.floor(at / 12), mod(at, 12)];
        return write(Date.UTC(y, mon, ends ? lastDay(y, mon) : Math.min(parts[0]!.d, lastDay(y, mon))));
      };
    }
  }
  const days = parts.map((p) => Date.UTC(p.y, p.m, p.d) / 86_400_000);
  const step = stepOf(days, 1);
  return step === null ? null : (i) => write((days[0]! + step * i) * 86_400_000);
}

function times(source: string[]): Rule | null {
  const m = source.map((s) => /^(\d\d):(\d\d)(?::(\d\d))?$/.exec(s));
  if (m.some((x) => !x || Number(x[1]) > 23 || Number(x[2]) > 59 || Number(x[3] ?? 0) > 59)) return null;
  const t = m.map((x) => Number(x![1]) * 3600 + Number(x![2]) * 60 + Number(x![3] ?? 0));
  const step = stepOf(t, 3600);
  const seconds = m.some((x) => x![3] !== undefined);
  return step === null
    ? null
    : (i) => {
        const s = mod(t[0]! + step * i, 86_400);
        return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}${seconds ? `:${pad(s % 60)}` : ""}`;
      };
}

function names(source: string[]): Rule | null {
  if (source[0]!.length > 20) return null;
  for (const { lang, names: list } of nameLists()) {
    const lower = list.map((n) => n.toLocaleLowerCase(lang));
    const at = source.map((s) => lower.indexOf(s.toLocaleLowerCase(lang)));
    if (at.includes(-1)) continue;
    // From December to January is one step on.
    const step = at.length === 1 ? 1 : mod(at[1]! - at[0]!, list.length);
    if (!step || at.some((x, i) => i > 0 && mod(x - at[i - 1]!, list.length) !== step)) continue;
    const s = source[0]!;
    const up = s === s.toLocaleUpperCase(lang) && s.length > 1;
    const small = s === s.toLocaleLowerCase(lang);
    return (i) => {
      const name = lower[mod(at[0]! + step * i, list.length)]!;
      return up ? name.toLocaleUpperCase(lang) : small ? name : name.slice(0, 1).toLocaleUpperCase(lang) + name.slice(1);
    };
  }
  return null;
}

/** Text with a number at its end ("Item 9") or its start ("9 km"); numbers of quarters go round from 4 to 1. */
function numbered(source: string[]): Rule | null {
  const split = (s: string) => {
    const digits = /\d+$/.exec(s.slice(-16))?.[0] ?? "";
    if (digits && digits.length < 16) return { before: s.slice(0, -digits.length), digits, after: "" };
    const first = /^\d{1,15}(?!\d)/.exec(s)?.[0];
    return first && !digits ? { before: "", digits: first, after: s.slice(first.length) } : null;
  };
  // Numbers, dates and times of their own aren't text.
  if (source.some((s) => asNumber(s) !== null || DATE.test(s) || /^\d+[:./-]\d/.test(s))) return null;
  const parts = source.map(split);
  const one = parts[0];
  if (!one || parts.some((p) => p?.before !== one.before || p.after !== one.after)) return null;
  const n = parts.map((p) => Number(p!.digits));
  const step = stepOf(n, 1);
  if (!step) return null;
  const width = parts.some((p) => p!.digits.startsWith("0")) ? one.digits.length : 1;
  const quarter = /^q$/i.test(one.before) && n.every((x) => x >= 1 && x <= 4);
  return (i) => {
    const x = n[0]! + step * i;
    return one.before + pad(quarter ? mod(x - 1, 4) + 1 : Math.abs(x), width) + one.after;
  };
}

/** The `count` cells after a line of source cells, or before it (the nearest first): the series they make, or the cells over again. */
export function continueSeries(source: string[], count: number, forward = true): Filled[] {
  const n = source.length;
  const plain = n > 0 && source.every((s) => s !== "" && !(s.length > 1 && s.startsWith("=")));
  const rule = plain ? (numbers(source) ?? dates(source) ?? times(source) ?? names(source) ?? numbered(source)) : null;
  return Array.from({ length: n ? count : 0 }, (_, k) => {
    const i = forward ? n + k : -1 - k;
    return rule ? { raw: rule(i) } : { copy: mod(i, n) };
  });
}
