/**
 * Numbers in tables written by people and programs of different countries (unit-tested). "1.500" alone may be one and a half
 * or fifteen hundred, so the other numbers of its column decide, then those of the whole table.
 */

/** Which mark separates decimals: known from the numbers, unknown, or both ways in one place. */
export type NumberStyle = "comma" | "dot" | "unknown" | "mixed";

const CURRENCY = "[₺$€£¥₽]|TL|TRY|USD|EUR|GBP|RUB";
const BEFORE = new RegExp(`^([-+]?)(?:${CURRENCY})`, "i");
const AFTER = new RegExp(`(?:${CURRENCY})$`, "i");

const tidy = (s: string) =>
  s
    .trim()
    .replace(/[\s\u00a0\u202f%]/g, "")
    .replace(/^\u2212/, "-")
    .replace(BEFORE, "$1")
    .replace(AFTER, "");

// Only one reading: decimals that aren't three digits, a leading zero or a long whole part, both marks, or two groups.
const COMMA = /^[-+]?(?:\d*,(?:\d{1,2}|\d{4,})|(?:0|\d{4,}),\d+|\d{1,3}(?:\.\d{3})+,\d+|\d{1,3}(?:\.\d{3}){2,})$/;
const DOT = /^[-+]?(?:\d*\.(?:\d{1,2}|\d{4,})|(?:0|\d{4,})\.\d+|\d{1,3}(?:,\d{3})+\.\d+|\d{1,3}(?:,\d{3}){2,})$/;

export function numberStyle(cells: Iterable<string>): NumberStyle {
  let comma = false;
  let dot = false;
  for (const cell of cells) {
    if (cell.length > 40 || !/[.,]/.test(cell)) continue;
    const t = tidy(cell);
    if (COMMA.test(t)) comma = true;
    else if (DOT.test(t)) dot = true;
    if (comma && dot) return "mixed";
  }
  return comma ? "comma" : dot ? "dot" : "unknown";
}

/**
 * Reads a number written in common ways: "1234.5", "1,234.5", "1.234,5", "1 234,5", "-3", "12%", "₺5", "5 TL". When the style isn't
 * known, a single comma followed by exactly three digits is a thousands separator (1,500 = 1500), any other one a decimal
 * comma (1,5 = 1.5), and a single dot a decimal point. Returns null when the text is not a number.
 */
export function toNumber(s: string, style: NumberStyle = "unknown"): number | null {
  let t = tidy(s);
  if (!t) return null;
  if (style === "comma" && /^[-+]?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else if (style === "comma" && /^[-+]?\d*,\d+$/.test(t)) t = t.replace(",", ".");
  else if (/^[-+]?\d{1,3}((\.\d{3}){2,}|(\.\d{3})+,\d+)$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
  else if (/^[-+]?\d+,\d+$/.test(t)) t = t.replace(",", ".");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const WHOLE = /^-?\d{16,400}$/;

/** The order of two cells read as `a` and `b`; whole numbers too long for that, such as order numbers, by all their digits. */
export function compareNumbers(a: number, b: number, x: string, y: string): number {
  if (a !== b) return a - b;
  const [s, t] = [x.trim(), y.trim()];
  if (s === t || !WHOLE.test(s) || !WHOLE.test(t)) return 0;
  const [m, n] = [BigInt(s), BigInt(t)];
  return m < n ? -1 : m > n ? 1 : 0;
}

/** The style of each column of a table; a column that doesn't tell follows the rest of the table. */
export function columnStyles(rows: readonly (readonly string[])[]): (column: number) => NumberStyle {
  const known = new Map<number, NumberStyle>();
  let table: NumberStyle | null = null;
  function* all() {
    for (const r of rows) yield* r;
  }
  function* column(c: number) {
    for (const r of rows) yield r[c] ?? "";
  }
  return (c) => {
    let style = known.get(c);
    if (!style) {
      style = numberStyle(column(c));
      if (style === "unknown") style = table ??= numberStyle(all());
      known.set(c, style);
    }
    return style;
  };
}

/** A reader for each column of a table. */
export function columnNumbers(rows: readonly (readonly string[])[]): (column: number) => (s: string) => number | null {
  const styles = columnStyles(rows);
  return (c) => {
    const style = styles(c);
    return (s) => toNumber(s, style);
  };
}

/** "1.234,50" as "1234.50"; other texts, codes with leading zeros and numbers too long to be exact stay as they are. */
export function plainComma(s: string): string {
  const t = s.trim().replace(/[\u00a0\u202f ]/g, "");
  if (!/^-?(?:[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?|(?:0|[1-9]\d*),\d+)$/.test(t) || t.replace(/\D/g, "").length > 15) return s;
  return t.replace(/\./g, "").replace(",", ".");
}

/** "1,234.50" as "1234.50", with the same exceptions. */
const plainDot = (s: string): string => {
  const t = s.trim();
  return /^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(t) && t.replace(/\D/g, "").length <= 15 ? t.replace(/,/g, "") : s;
};

/** The rows with their numbers in plain notation, for a workbook; unclear columns stay as they are. */
export function plainNumbers(rows: string[][]): string[][] {
  const styles = columnStyles(rows);
  return rows.map((r) =>
    r.map((v, c) => {
      if (!/\d[.,]\d/.test(v)) return v;
      const style = styles(c);
      return style === "comma" ? plainComma(v) : style === "dot" ? plainDot(v) : v;
    }),
  );
}

/** The other way round: plain numbers with a decimal comma, for programs that expect one, such as Excel in Turkey and Russia. */
export function commaNumbers(rows: string[][]): string[][] {
  return rows.map((r) => r.map((v) => (/^-?(?:0|[1-9]\d*)\.\d+(?:e[-+]?\d+)?$/i.test(v) ? v.replace(".", ",") : v)));
}
