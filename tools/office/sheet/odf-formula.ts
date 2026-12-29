/**
 * Formulas as OpenDocument spreadsheets write them (OpenFormula), to and from the way they are typed:
 * references in brackets with a dot after the sheet ([$Sheet2.A1:.B3]), semicolons between
 * arguments, | between the rows of an array, TRUE() and FALSE(), and prefixed names for functions
 * the format doesn't have. Own code.
 */
import { colIndex, mapReferences, MAX_FORMULA, shiftFormula, spanText, type CellRef } from "./formula";

/** Functions OpenFormula doesn't define; LibreOffice reads and writes them with this prefix. */
const MICROSOFT = new Set([
  "CEILING.MATH", "CONCAT", "COVARIANCE.P", "COVARIANCE.S", "FLOOR.MATH", "FORECAST.LINEAR", "IFS", "MAXIFS", "MINIFS", "MODE.SNGL", "NETWORKDAYS.INTL", "NORM.DIST", "NORM.INV", "NORM.S.DIST", "NORM.S.INV", "PERCENTILE.EXC",
  "PERCENTILE.INC", "PERCENTRANK.INC", "QUARTILE.EXC", "QUARTILE.INC", "RANK.AVG", "RANK.EQ", "STDEV.P", "STDEV.S", "SWITCH", "TEXTAFTER", "TEXTBEFORE", "TEXTJOIN", "VAR.P", "VAR.S", "WORKDAY.INTL", "XLOOKUP",
  "XMATCH",
]);
const PREFIX = "COM.MICROSOFT.";
/** Functions that OpenFormula renamed. */
const OLD = new Set(["NORMSDIST", "NORMSINV"]);
const OLD_PREFIX = "LEGACY.";

const TEXT = '"(?:[^"]|"")*"';
/** A quoted name isn't followed by another, so there is one way to read it, however many quotes there are. */
const BRACKETS = "\\[(?:'(?:[^']|'')*'(?!')|[^\\[\\]'])*\\]";
/** A quote or bracket that isn't closed takes the rest, so the text is read once. */
const PIECES = new RegExp(`${TEXT}|${BRACKETS}|["[][\\s\\S]*|(?:TRUE|FALSE)\\(\\s*\\)|[\\p{L}_][\\p{L}\\p{N}_.]*|[{};,|]`, "gu");

const SHEET = "\\$?(?:'(?:[^']|'')*'|[^\\s'.:\\[\\]#]+)";
const PLACE = "\\$?[A-Za-z]{1,3}\\$?\\d{1,7}|\\$?[A-Za-z]{1,3}|\\$?\\d{1,7}";
const REFERENCE = new RegExp(`^(${SHEET})?\\.(${PLACE})(?::(${SHEET})?\\.(${PLACE}))?$`, "u");

/** A bracketed reference as it is typed; null for one the editor can't have (other files, several sheets). */
function typedReference(ref: string): string | null {
  if (/#REF!/i.test(ref) && !/['#].*#/.test(ref)) return "#REF!";
  const m = REFERENCE.exec(ref);
  if (!m) return null;
  const name = (s: string | undefined) => s?.replace(/^\$/, "").replace(/^'([\s\S]*)'$/, (_, x: string) => x.replace(/''/g, "'"));
  const [sheet, other] = [name(m[1]), name(m[3])];
  if (other !== undefined && other !== sheet) return null;
  const kind = (s: string) => (/[A-Za-z]/.test(s) ? 1 : 0) + (/\d/.test(s) ? 2 : 0);
  if (kind(m[2]!) !== (m[4] ? kind(m[4]) : 3)) return null;
  return (sheet === undefined ? "" : `'${sheet.replace(/'/g, "''")}'!`) + m[2]! + (m[4] ? `:${m[4]}` : "");
}

/** A formula from an OpenDocument file as it is typed, starting with "="; one it can't turn stays as it is, for the editor to say so. */
export function fromOdf(src: string): string {
  const m = /^(?:([a-z]+):)?=([\s\S]*)$/i.exec(src.trim());
  if (!m) return "=" + src;
  const body = m[2]!;
  if (body.length > 2 * MAX_FORMULA) return "=" + body;
  // Excel names its own syntax in the files it writes.
  if (m[1]?.toLowerCase() === "msoxl") return "=" + body;
  let inArray = false;
  let bad = false;
  const out = body.replace(PIECES, (piece) => {
    if (piece[0] === '"') return piece;
    if (piece[0] === "[") {
      const ref = piece.endsWith("]") ? typedReference(piece.slice(1, -1)) : null;
      if (ref === null) bad = true;
      return ref ?? piece;
    }
    if (piece.endsWith(")")) return piece.slice(0, piece.indexOf("("));
    if (piece === "{" || piece === "}") inArray = piece === "{";
    else if (piece === ";") return ",";
    else if (piece === "|" && inArray) return ";";
    else if (piece.toUpperCase().startsWith(PREFIX)) return piece.slice(PREFIX.length);
    else if (piece.toUpperCase().startsWith(OLD_PREFIX) && OLD.has(piece.slice(OLD_PREFIX.length).toUpperCase())) return piece.slice(OLD_PREFIX.length);
    return piece;
  });
  // Tidied to the editor's own spelling, where sheet names have quotes only when they need them.
  return bad ? "=" + body : mapReferences(out, spanText);
}

/** A typed formula (without "=") as OpenDocument files store it. */
export function toOdf(src: string): string {
  const refs = mapReferences(src, ({ sheet, from, to, whole }) => {
    const cell = (r: CellRef) => (whole ? spanText({ from: r, to: r, whole }).split(":")[0]! : spanText({ from: r }));
    const name = sheet === undefined ? "" : /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? `$${sheet}` : `$'${sheet.replace(/'/g, "''")}'`;
    return `[${name}.${cell(from)}${to ? `:.${cell(to)}` : ""}]`;
  }).slice(1);
  let inArray = false;
  return (
    "of:=" +
    refs.replace(PIECES, (piece, at: number) => {
      if (piece[0] === '"' || piece[0] === "[" || piece.endsWith(")")) return piece;
      if (piece === "{" || piece === "}") inArray = piece === "{";
      else if (piece === ",") return ";";
      else if (piece === ";") return inArray ? "|" : ";";
      else if (/[\p{L}_]/u.test(piece[0]!)) {
        const called = /^\s*\(/.test(refs.slice(at + piece.length, at + piece.length + 20));
        const up = piece.toUpperCase();
        if (!called) return !inArray && (up === "TRUE" || up === "FALSE") ? `${up}()` : piece;
        return MICROSOFT.has(up) ? PREFIX + up : OLD.has(up) ? OLD_PREFIX + up : up;
      }
      return piece;
    })
  );
}

/** What a named range or expression stands for, written for cell A1 (relative references count from its base cell). */
export function odfNameText(range: string | undefined, expression: string | undefined, base: string | undefined): string | null {
  const text = range !== undefined ? fromOdf(`of:=[${range}]`) : expression !== undefined ? fromOdf(/^[a-z]+:=/i.test(expression) ? expression : `of:=${expression}`) : null;
  if (!text) return null;
  const at = /\.\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(base ?? "");
  const moved = at ? shiftFormula(text, 1 - Number(at[2]), -colIndex(at[1]!)) : text;
  // A place above or left of the base cell can't be written for A1.
  return moved.includes("#REF!") && !text.includes("#REF!") ? null : moved.slice(1);
}

/** A defined name as the file has it: a range of cells, or an expression. */
export function odfNameXml({ name, formula }: { name: string; formula: string }, sheet: string, esc: (s: string) => string): string {
  const text = toOdf(formula);
  const base = /\[([\s\S]*)\]/.exec(toOdf(`=${spanText({ sheet, from: { row: 0, col: 0, absRow: true, absCol: true } })}`))![1]!;
  const cells = /^of:=\[([^[\]]*\.\$[A-Z]+\$\d+(?::\.\$[A-Z]+\$\d+)?)\]$/.exec(text);
  const start = `table:name="${esc(name)}" table:base-cell-address="${esc(base)}"`;
  return cells ? `<table:named-range ${start} table:cell-range-address="${esc(cells[1]!)}"/>` : `<table:named-expression ${start} table:expression="${esc(text)}"/>`;
}
