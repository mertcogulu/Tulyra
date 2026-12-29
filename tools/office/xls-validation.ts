/**
 * Rules for what may be entered in cells, read from and written into Excel 97–2003 files (BIFF8: the DVAL and DV
 * records). Own code, from the published format (MS-XLS), with the flags and field order compared with LibreOffice's source.
 */
import { anchorOf, MAX_RANGES, MAX_RULES } from "./conditional";
import type { MergedRange } from "./merges";
import { parseFormula, shiftFormula, type Node } from "./sheet/formula";
import { OPERATORS, type Validation } from "./validation";
import type { XlsTokens } from "./xls-formula";
import { xlsTokens } from "./xls-formula-write";
import { pack } from "./xls-write";

const TYPES: Validation["type"][] = ["none", "whole", "decimal", "list", "date", "time", "textLength", "custom"];
/** The most ranges of a rule, and characters of its texts, that such Excels take. */
const RANGES = 432;
const LIMITS = { promptTitle: 32, errorTitle: 32, prompt: 255, error: 225 } as const;
/** The texts in the order they stand in the file. */
const TEXTS = ["promptTitle", "errorTitle", "prompt", "error"] as const;
const FLAG = { typed: 0x80, blank: 0x100, noArrow: 0x200, prompt: 0x40000, error: 0x80000 };

export interface XlsValidationSource {
  text: (d: Uint8Array, at: number) => { text: string; end: number };
  /** A formula's text for a cell. */
  formula: (tokens: XlsTokens, row: number, col: number) => string | null;
  date1904: boolean;
}

/** Collects a sheet's rules from its DV records. */
export class XlsValidations {
  private readonly found: Validation[] = [];
  private room = MAX_RANGES;

  constructor(private readonly from: XlsValidationSource) {}

  add(d: Uint8Array) {
    if (this.found.length >= MAX_RULES) return;
    const rule = this.read(d);
    if (rule && (this.room -= rule.ranges.length) >= 0) this.found.push(rule);
  }

  list(): Validation[] | undefined {
    return this.found.length ? this.found : undefined;
  }

  /** A rule; null for one that is cut short or says what this site can't read. */
  private read(d: Uint8Array): Validation | null {
    const word = (at: number) => d[at]! | (d[at + 1]! << 8);
    if (d.length < 4) return null;
    const flags = (word(0) | (word(2) << 16)) >>> 0;
    const type = TYPES[flags & 0x0f];
    if (!type) return null;
    let at = 4;
    const v: Validation = { ranges: [], type, formulas: [] };
    for (const k of TEXTS) {
      if (at + 3 > d.length) return null;
      const { text, end } = this.from.text(d, at);
      if (end > d.length) return null;
      at = end;
      // Text that isn't there is a single zero character.
      const shown = text.replace(/\0/g, "").replace(/\r\n?/g, "\n").slice(0, 255);
      if (shown) v[k] = shown;
    }
    const parts: Uint8Array[] = [];
    for (let i = 0; i < 2; i++) {
      if (at + 4 > d.length) return null;
      const size = word(at);
      if (at + 4 + size > d.length) return null;
      parts.push(d.subarray(at + 4, at + 4 + size));
      at += 4 + size;
    }
    if (at + 2 > d.length) return null;
    const count = word(at);
    at += 2;
    for (let i = 0; i < count && at + 8 <= d.length && i < MAX_RANGES; i++, at += 8) {
      const [top, bottom, left, right] = [word(at), word(at + 2), word(at + 4), word(at + 6)];
      if (top <= bottom && left <= right && right <= 255) v.ranges.push({ top, left, bottom, right });
    }
    if (!v.ranges.length) return null;

    if (type !== "none" && type !== "list" && type !== "custom") {
      const operator = OPERATORS[(flags >>> 20) & 0x0f];
      if (!operator) return null;
      v.operator = operator;
    }
    const needed = type === "none" ? 0 : v.operator === "between" || v.operator === "notBetween" ? 2 : 1;
    const first = anchorOf(v.ranges);
    for (const rgce of parts.slice(0, needed)) {
      let f = rgce.length ? this.from.formula({ rgce, extra: new Uint8Array() }, first.row, first.col) : null;
      if (f === null) return null;
      // Typed items stand apart by zero characters.
      if (type === "list" && flags & FLAG.typed) f = f.replace(/\0/g, ",");
      if (type === "date" && this.from.date1904 && /^=\d+(\.\d+)?$/.test(f)) f = `=${Number(f.slice(1)) + 1462}`;
      v.formulas.push(f);
    }
    const style = (flags >>> 4) & 7;
    if (!(flags & FLAG.error)) v.lenient = "off";
    else if (style === 1 || style === 2) v.lenient = style === 1 ? "warning" : "information";
    if (type === "list" && flags & FLAG.noArrow) v.noArrow = true;
    if (!(flags & FLAG.blank)) v.noBlank = true;
    if ((v.prompt || v.promptTitle) && !(flags & FLAG.prompt)) v.noPrompt = true;
    return type !== "none" || v.prompt || v.promptTitle ? v : null;
  }
}

/** A rule as the contents of a DV record; null for one the format can't hold, such as a list on another sheet. */
function record(v: Validation, sheet: string, name?: (name: string) => number | null): Uint8Array | null {
  const ranges = v.ranges.filter((m) => m.top <= 0xffff && m.left <= 0xff).map((m) => ({ ...m, bottom: Math.min(m.bottom, 0xffff), right: Math.min(m.right, 0xff) }));
  if (!ranges.length || ranges.length > RANGES) return null;
  const [old, base] = [anchorOf(v.ranges), anchorOf(ranges)];
  let flags = TYPES.indexOf(v.type) | (v.noBlank ? 0 : FLAG.blank) | (v.noArrow ? FLAG.noArrow : 0);
  if (v.operator) flags |= OPERATORS.indexOf(v.operator) << 20;
  if (v.lenient !== "off") flags |= FLAG.error | (v.lenient === "warning" ? 0x10 : v.lenient === "information" ? 0x20 : 0);
  if ((v.prompt || v.promptTitle) && !v.noPrompt) flags |= FLAG.prompt;

  const formulas: Uint8Array[] = [];
  for (const f of v.formulas) {
    let node: Node;
    try {
      node = parseFormula(shiftFormula(f, base.row - old.row, base.col - old.col));
    } catch {
      return null;
    }
    if (v.type === "list" && node.t === "str") {
      flags |= FLAG.typed;
      node = { ...node, v: node.v.replace(/,/g, "\0") };
    }
    const t = xlsTokens(node, () => null, false, { ...base, sheet, cells: v.type === "list" }, name);
    if (!t || t.extra.length) return null;
    formulas.push(t.rgce);
  }
  const text = (s: string): Uint8Array => pack([2, s.length], [1, 1], ...Array.from({ length: s.length }, (_, i): [2, number] => [2, s.charCodeAt(i)]));
  const formula = (i: number): Uint8Array => pack([2, formulas[i]?.length ?? 0], [2, 0], formulas[i] ?? new Uint8Array());
  const box = (m: MergedRange): [2, number][] => [[2, m.top], [2, m.bottom], [2, m.left], [2, m.right]];
  return pack([4, flags], ...TEXTS.map((k) => text(v[k]?.slice(0, LIMITS[k]) || "\0")), formula(0), formula(1), [2, ranges.length], ...ranges.flatMap(box));
}

/** Whether a rule of a sheet can be kept in an XLS file that has these names (in capitals). */
export const validationFitsXls = (v: Validation, sheet: string, names?: ReadonlySet<string>) => record(v, sheet, (n) => (names?.has(n.toUpperCase()) ? 1 : null)) !== null;

/** The records of a sheet's rules, as [type, contents]; ones that don't fit are left out. */
export function validationRecords(rules: Validation[], sheet: string, name?: (name: string) => number | null): [number, Uint8Array][] {
  const list = rules.flatMap((v): [number, Uint8Array][] => {
    const body = record(v, sheet, name);
    return body ? [[0x01be, body]] : [];
  }).slice(0, 0xfffe);
  return list.length ? [[0x01b2, pack([2, 0], [4, 0], [4, 0], [4, 0xffffffff], [4, list.length])], ...list] : [];
}
