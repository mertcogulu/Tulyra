/**
 * Filters of OpenDocument spreadsheets, which LibreOffice stores as the conditions of a database range with
 * buttons, read into those of filter.ts and written from them. Own code.
 */
import { table } from "@/lib/table";
import { parseSqref } from "./conditional";
import { AUTO_TEXT, colorFilter, topFilter, type FilterColumn, type FilterTest, type SheetFilter } from "./filter";
import { fixedFilter } from "./filter-period";
import { formatNumber } from "./num-format";
import { splitOutside } from "./odf-conditional";
import { cellName } from "./sheet/formula";
import { asNumber, isoToSerial, type Sheet } from "./xlsx";
import { elements, type XNode } from "./xml";

/** One condition: a column's part, without its place on the sheet. */
type Part = Omit<FilterColumn, "col">;
type Group = { field: number; part: Part }[];

/** Most ways to be shown one filter is written out as, or read. */
const MAX_GROUPS = 16;
const SIGNS: Record<string, FilterTest["operator"]> = table({ "=": "equal", "!=": "notEqual", ">": "greaterThan", ">=": "greaterThanOrEqual", "<": "lessThan", "<=": "lessThanOrEqual" });
/** Names of comparisons with part of a text, and where wildcards stand for them. */
const PARTS: [string, "equal" | "notEqual", boolean, boolean][] = [
  ["contains", "equal", true, true],
  ["does-not-contain", "notEqual", true, true],
  ["begins-with", "equal", false, true],
  ["does-not-begin-with", "notEqual", false, true],
  ["ends-with", "equal", true, false],
  ["does-not-end-with", "notEqual", true, false],
];
const plain = (s: string) => s.replace(/[~*?]/g, "~$&");

/** A pattern of plain text, "." and ".*" as text with wildcards; null for any other. */
function fromPattern(src: string): string | null {
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\" && i + 1 < src.length && /[^A-Za-z0-9]/.test(src[i + 1]!)) out += plain(src[++i]!);
    else if (c === "." && src[i + 1] === "*") {
      out += "*";
      i++;
    } else if (c === ".") out += "?";
    else if (/[\\^$*+?()[\]{}|]/.test(c)) return null;
    else out += c;
  }
  return out;
}

function readCondition(n: XNode): Part | null {
  const value = n.attrs["table:value"] ?? "";
  const operator = n.attrs["table:operator"] ?? "";
  const type = n.attrs["loext:data-type"];
  if (type === "background-color" || type === "text-color") {
    const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
    return operator === "=" && (hex || value === "transparent" || value === "window-font-color") ? { color: colorFilter(hex?.toUpperCase() ?? null, type === "text-color") } : null;
  }
  if (type) return null;
  const ranked = /^(top|bottom) (values|percent)$/.exec(operator);
  if (ranked) {
    const top = topFilter(Number(value), ranked[1] === "bottom", ranked[2] === "percent");
    return top && { top };
  }
  if (operator === "empty") return { blanks: true };
  if (operator === "!empty") return { tests: [{ operator: "notEqual", value: " " }] };
  if (operator === "=") {
    const items = elements(n).filter((x) => x.name === "table:filter-set-item").map((x) => x.attrs["table:value"] ?? "");
    const values = items.length ? items : [value];
    const filled = values.filter(Boolean).slice(0, 100_000);
    return { ...(filled.length ? { values: filled } : {}), ...(filled.length < values.length ? { blanks: true } : {}) };
  }
  const sign = SIGNS[operator];
  if (sign) return { tests: [{ operator: sign, value: sign === "notEqual" ? plain(value) : value }] };
  const part = PARTS.find(([name]) => name === operator);
  if (part) return { tests: [{ operator: part[1], value: `${part[2] ? "*" : ""}${plain(value)}${part[3] ? "*" : ""}` }] };
  const pattern = operator === "match" || operator === "!match" ? fromPattern(value) : null;
  return pattern === null ? null : { tests: [{ operator: operator === "match" ? "equal" : "notEqual", value: pattern }] };
}

/** The ways a row can pass: groups of conditions that must all hold. */
function groupsOf(n: XNode, depth = 0): Group[] | null {
  if (n.name === "table:filter-condition") {
    const field = Number(n.attrs["table:field-number"]);
    const part = readCondition(n);
    return part && Number.isInteger(field) && field >= 0 ? [[{ field, part }]] : null;
  }
  const and = n.name === "table:filter-and";
  if (depth > 8 || (!and && n.name !== "table:filter-or")) return null;
  let out: Group[] = and ? [[]] : [];
  for (const x of elements(n)) {
    const groups = groupsOf(x, depth + 1);
    if (!groups) return null;
    out = and ? out.flatMap((g) => groups.map((h) => [...g, ...h])) : [...out, ...groups];
    if (out.length > (and ? MAX_GROUPS : 256)) return null;
  }
  return out;
}

/** A value looked for as a comparison, to stand beside another one. */
const asTest = (p: Part): FilterTest | null =>
  p.tests?.length === 1 ? p.tests[0]! : p.tests ? null : p.values?.length === 1 && !p.blanks ? { operator: "equal", value: plain(p.values[0]!) } : p.blanks && !p.values ? { operator: "equal", value: " " } : null;

function twoTests(a: Part, b: Part, both: boolean): Part | null {
  const [x, y] = [asTest(a), asTest(b)];
  return x && y ? { tests: [x, y], ...(both ? { both: true } : {}) } : null;
}

/** Groups as what each column must be; null when columns can't be told apart so. */
function columnsOf(groups: Group[]): Map<number, Part> | null {
  const fields = new Set(groups.flatMap((g) => g.map((c) => c.field)));
  const out = new Map<number, Part>();
  let ways = 1;
  for (const field of fields) {
    const found = new Map<string, Part[]>();
    for (const g of groups) {
      const parts = g.filter((c) => c.field === field).map((c) => c.part);
      if (!parts.length) return null;
      found.set(JSON.stringify(parts), parts);
    }
    ways *= found.size;
    const choices = [...found.values()];
    let part: Part | null = null;
    if (choices.length === 1) part = choices[0]!.length === 1 ? choices[0]![0]! : choices[0]!.length === 2 ? twoTests(choices[0]![0]!, choices[0]![1]!, true) : null;
    else if (choices.some((c) => c.length > 1 || c[0]!.top || c[0]!.color)) return null;
    else if (choices.every((c) => !c[0]!.tests)) {
      const values = choices.flatMap((c) => c[0]!.values ?? []);
      part = { ...(values.length ? { values } : {}), ...(choices.some((c) => c[0]!.blanks) ? { blanks: true } : {}) };
    } else if (choices.length === 2) part = twoTests(choices[0]![0]!, choices[1]![0]!, false);
    if (!part) return null;
    out.set(field, part);
  }
  // Every choice of one column must go with every one of the others.
  return new Set(groups.map((g) => JSON.stringify([...g].sort((a, b) => a.field - b.field)))).size === ways ? out : null;
}

/** The filters of a workbook, by the name of their sheet. Conditions not known here have no say; the rows they hid stay hidden. */
export function readOdfFilters(book: XNode): Map<string, SheetFilter> {
  const out = new Map<string, SheetFilter>();
  const list = elements(book).find((x) => x.name === "table:database-ranges");
  for (const n of list ? elements(list) : []) {
    if (n.name !== "table:database-range" || n.attrs["table:display-filter-buttons"] !== "true") continue;
    const ends = splitOutside(n.attrs["table:target-range-address"] ?? "", (ch) => ch === ":");
    const dot = ends[0]!.lastIndexOf(".");
    const sheet = ends[0]!.slice(0, Math.max(0, dot)).replace(/^\$/, "").replace(/^'([\s\S]*)'$/, (_, s: string) => s.replace(/''/g, "'"));
    const range = parseSqref(ends.map((p) => p.slice(p.lastIndexOf(".") + 1)).join(":"))[0];
    if (dot < 0 || !range || out.has(sheet)) continue;
    const root = elements(n).find((x) => x.name === "table:filter");
    const first = root && elements(root)[0];
    const groups = first ? groupsOf(first) : null;
    const columns = groups?.length ? columnsOf(groups) : null;
    out.set(sheet, {
      range,
      columns: [...(columns ?? [])].flatMap(([field, part]) => (range.left + field <= range.right ? [{ col: range.left + field, ...part }] : [])).sort((a, b) => a.col - b.col),
    });
  }
  return out;
}

/** The texts of the dates that a column's filter keeps, as its cells show them: dates have no form of their own here. */
function dateTexts(sheet: Sheet, range: SheetFilter["range"], c: FilterColumn): string[] {
  const out = new Set<string>();
  for (let r = range.top + 1; r <= Math.min(range.bottom, sheet.rows.length - 1); r++) {
    const text = sheet.rows[r]![c.col] ?? "";
    const serial = isoToSerial(text)?.serial;
    if (serial === undefined || !c.dates!.some((d) => text.replace(" ", "T").startsWith(d))) continue;
    const code = sheet.styles?.[r]?.[c.col]?.numFmt;
    out.add((code && formatNumber(serial, code, "en")?.text) || text);
  }
  return [...out];
}

/** A comparison's operator and value; text with other wildcards than at its ends goes as a pattern. */
function testParts({ operator, value }: FilterTest): [string, string] {
  if (operator !== "equal" && operator !== "notEqual") return [Object.keys(SIGNS).find((k) => SIGNS[k] === operator)!, value];
  if (value.trim() === "") return [operator === "equal" ? "empty" : "!empty", ""];
  // Pieces: characters, and wildcards apart from real stars and question marks.
  const pieces = value.match(/~[~*?]|[\s\S]/g)!;
  const wild = (p: string | undefined) => p === "*";
  const [head, tail] = [wild(pieces[0]), pieces.length > 1 && wild(pieces.at(-1))];
  const inner = pieces.slice(head ? 1 : 0, tail ? -1 : undefined);
  const literal = (p: string) => (p.length > 1 ? p[1]! : p);
  if (!inner.some((p) => p === "*" || p === "?") && (inner.length || !head)) {
    const name = head || tail ? PARTS.find(([, o, h, t]) => o === operator && h === head && t === tail)![0] : operator === "equal" ? "=" : "!=";
    return [name, inner.map(literal).join("")];
  }
  return [operator === "equal" ? "match" : "!match", pieces.map((p) => (p === "*" ? ".*" : p === "?" ? "." : literal(p).replace(/[\\^$*+?.()[\]{}|]/g, "\\$&"))).join("")];
}

/** The database range of a sheet's filter; `name` is the sheet's name in the file and `index` its place. */
export function odfFilterXml(filter: SheetFilter, sheet: Sheet, name: string, index: number, esc: (s: string) => string): string {
  const f = fixedFilter(filter, sheet.rows);
  const condition = (field: number, operator: string, value: string, items: string[] = []) => {
    const number = !items.length && operator in SIGNS && asNumber(value) !== null;
    const open = `<table:filter-condition table:field-number="${field}" table:value="${esc(value)}" table:operator="${esc(operator)}"${number ? ' table:data-type="number"' : ""}`;
    return items.length ? `${open}>${items.map((x) => `<table:filter-set-item table:value="${esc(x)}"/>`).join("")}</table:filter-condition>` : `${open}/>`;
  };
  // Each column: the conditions that must hold together, or a choice of two.
  let groups: string[][] | null = [[]];
  for (const c of f.columns) {
    const field = c.col - f.range.left;
    if (c.color) {
      // As LibreOffice writes them; the standard has no colours.
      const { hex, font } = c.color;
      const value = font && hex === AUTO_TEXT ? "window-font-color" : hex ? `#${hex.toLowerCase()}` : "transparent";
      const one = `<table:filter-condition table:field-number="${field}" table:value="${value}" table:operator="=" loext:data-type="${font ? "text" : "background"}-color"/>`;
      groups = groups.map((g) => [...g, one]);
      continue;
    }
    if (c.top) {
      const one = condition(field, `${c.top.bottom ? "bottom" : "top"} ${c.top.percent ? "percent" : "values"}`, String(c.top.count));
      groups = groups.map((g) => [...g, one]);
      continue;
    }
    if (c.tests) {
      const tests = c.tests.map((t) => condition(field, ...testParts(t)));
      const together = c.both || tests.length < 2;
      // Each choice doubles the ways, so they are counted before they are made.
      if (!together && groups.length * tests.length > MAX_GROUPS) {
        groups = null;
        break;
      }
      groups = together ? groups.map((g) => [...g, ...tests]) : groups.flatMap((g) => tests.map((t) => [...g, t]));
      continue;
    }
    const found = [...(c.values ?? []), ...(c.dates ? dateTexts(sheet, f.range, c) : []), ...(c.blanks ? [""] : [])];
    // Dates that no cell has any more keep nothing, not the empty cells.
    const items = found.length ? found : (c.dates ?? []);
    const one = items.length === 1 && items[0] === "" ? condition(field, "empty", "") : condition(field, "=", items[0] ?? "", items.length > 1 ? items : []);
    groups = groups.map((g) => [...g, one]);
  }
  const all = (g: string[]) => (g.length > 1 ? `<table:filter-and>${g.join("")}</table:filter-and>` : g[0]!);
  const body = !f.columns.length || !groups ? "" : `<table:filter>${groups.length > 1 ? `<table:filter-or>${groups.map(all).join("")}</table:filter-or>` : all(groups[0]!)}</table:filter>`;
  const place = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
  const address = `${place}.${cellName(f.range.top, f.range.left)}:${place}.${cellName(f.range.bottom, f.range.right)}`;
  return `<table:database-range table:name="__Anonymous_Sheet_DB__${index}" table:target-range-address="${esc(address)}" table:display-filter-buttons="true"${body ? `>${body}</table:database-range>` : "/>"}`;
}
