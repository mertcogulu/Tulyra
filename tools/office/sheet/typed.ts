/**
 * What people type or paste into a cell, in the way their language writes it: "12,5" and "30.12.2026" on Turkish and Russian
 * pages, "1,234.5" and "12/30/2026" on English ones. Cells keep plain numbers and ISO dates (unit-tested).
 */
import { dateReader, monthFirst, type DateReader } from "@/tools/data/dates";
import { plainComma, plainNumbers } from "@/tools/data/numbers";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** A date as cells keep it; before 1900, which spreadsheets don't know, null. */
function isoDate(read: DateReader, s: string): string | null {
  const ms = read(s);
  if (ms === null) return null;
  const d = new Date(ms);
  if (d.getUTCFullYear() < 1900) return null;
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (!s.includes(":")) return day;
  return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${d.getUTCSeconds() ? `:${pad(d.getUTCSeconds())}` : ""}`;
}

const ISO = /^\d{4}-\d\d-\d\d/;

/** `before` is what the cell held: "1.234" changed to "1.235" is still a decimal number, also on a Turkish page. */
export function typedText(text: string, locale: string, before = ""): string {
  const t = text.trim();
  if (!/^[-\d]/.test(t) || t.length > 40 || ISO.test(t)) return text;
  if (/^\d+([-./])\d+\1\d+/.test(t)) {
    const read = dateReader([t], monthFirst(locale));
    const date = read && isoDate(read, t);
    if (date) return date;
  }
  if (locale === "en") return /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, "") : text;
  // Russian separates thousands with spaces, so there a dot before three digits is a decimal point.
  if (/^-?\d{1,3}\.\d{3}$/.test(t) && (locale !== "tr" || /^-?\d+\.\d+$/.test(before))) return text;
  const plain = plainComma(t);
  return plain === t ? text : plain;
}

/** The two values of a panel's fields; what wasn't changed stays as it was. */
export function typedFields<T extends { a: string; b: string }>(draft: T, first: { a: string; b: string }, locale: string): T {
  const read = (now: string, was: string) => (now === was ? now : typedText(now.trim(), locale, was));
  return { ...draft, a: read(draft.a, first.a), b: read(draft.b, first.b) };
}

/** A pasted block or an opened CSV file: here the other cells of a column tell how its numbers and dates are written. */
export function typedBlock(rows: string[][], locale: string): string[][] {
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const readers: (DateReader | null)[] = [];
  for (let c = 0; c < width; c++) {
    const column = rows.map((r) => r[c] ?? "");
    // The first row may hold titles.
    readers.push(column.some((v) => /^\s*\d+[-./]\d+[-./]\d/.test(v)) ? (dateReader(column, monthFirst(locale)) ?? dateReader(column.slice(1), monthFirst(locale))) : null);
  }
  return plainNumbers(rows).map((r) =>
    r.map((v, c) => {
      const read = readers[c];
      return read && v && !ISO.test(v) ? (isoDate(read, v) ?? v) : v;
    }),
  );
}
