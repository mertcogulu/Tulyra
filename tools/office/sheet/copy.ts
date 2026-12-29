/** What goes along with copied cells besides their contents: formatting, merged cells and rules of conditional formatting. Own code, unit-tested. */
import type { Validation } from "../validation";
import { anchorOf, mapRule, MAX_RANGES, MAX_RULES, type CondRule } from "../conditional";
import { overlaps, type MergedRange } from "../merges";
import { shiftFormula } from "./formula";
import { setStyles, type EditBook, type EditSheet } from "./model";

/** Copied cells: the sheet as it was then, and where on it they are. */
export interface CopiedLook {
  sheet: EditSheet;
  box: MergedRange;
}

const within = (m: MergedRange, box: MergedRange): MergedRange | null => (overlaps(m, box) ? { top: Math.max(m.top, box.top), left: Math.max(m.left, box.left), bottom: Math.min(m.bottom, box.bottom), right: Math.min(m.right, box.right) } : null);

/** The parts of a range outside a box: at most four. */
export function outside(m: MergedRange, box: MergedRange): MergedRange[] {
  const x = within(m, box);
  if (!x) return [m];
  const parts = [
    { ...m, bottom: x.top - 1 },
    { ...m, top: x.bottom + 1 },
    { ...m, top: x.top, bottom: x.bottom, right: x.left - 1 },
    { ...m, top: x.top, bottom: x.bottom, left: x.right + 1 },
  ];
  return parts.filter((p) => p.top <= p.bottom && p.left <= p.right);
}

/** Ranges that make one bigger range together joined, so that filling cells one by one doesn't leave a rule in pieces. */
export function joinRanges(ranges: MergedRange[]): MergedRange[] {
  if (ranges.length > 60) return ranges;
  const out = ranges.slice();
  for (let i = 0; i < out.length; i++)
    for (let k = i + 1; k < out.length; k++) {
      const [a, b] = [out[i]!, out[k]!];
      const tall = a.left === b.left && a.right === b.right && a.top <= b.bottom + 1 && b.top <= a.bottom + 1;
      const wide = a.top === b.top && a.bottom === b.bottom && a.left <= b.right + 1 && b.left <= a.right + 1;
      if (!tall && !wide) continue;
      out[i] = { top: Math.min(a.top, b.top), left: Math.min(a.left, b.left), bottom: Math.max(a.bottom, b.bottom), right: Math.max(a.right, b.right) };
      out.splice(k, 1);
      // The bigger range may go with ones looked at before.
      i = -1;
      break;
    }
  return out;
}

/** A rule for other ranges: its formulas, written for the first cell, go along with it. */
function ruleFor<T extends CondRule | Validation>(rule: T, ranges: MergedRange[]): T {
  const [old, now] = [anchorOf(rule.ranges), anchorOf(ranges)];
  const [dr, dc] = [now.row - old.row, now.col - old.col];
  return { ...(dr || dc ? mapRule(rule, (f) => shiftFormula(f, dr, dc)) : rule), ranges };
}

/** A sheet's rules with the cells of a box taken out of them. */
const rulesOutside = <T extends CondRule | Validation>(rules: T[] | undefined, box: MergedRange): { rule: T | null; from: T }[] =>
  (rules ?? []).flatMap((rule): { rule: T | null; from: T }[] => {
    if (!rule.ranges.some((m) => overlaps(m, box))) return [{ rule, from: rule }];
    const ranges = rule.ranges.flatMap((m) => outside(m, box));
    return [{ rule: ranges.length ? ruleFor(rule, ranges) : null, from: rule }];
  });

function withParts(book: EditBook, sheet: number, conditional: CondRule[], validations: Validation[], merges: MergedRange[]): EditBook {
  const next: EditSheet = { ...book.sheets[sheet]! };
  if (conditional.length) next.conditional = conditional;
  else delete next.conditional;
  if (validations.length) next.validations = validations;
  else delete next.validations;
  if (merges.length) next.merges = merges;
  else delete next.merges;
  return { ...book, sheets: book.sheets.map((s, i) => (i === sheet ? next : s)) };
}

/**
 * The look of copied cells given to those of `to`, in place of their own, over and over when `to` is
 * bigger than the copy. `origin` is where one of the copies starts (the top left of `to` when not given).
 */
export function pasteLook(book: EditBook, sheet: number, { sheet: from, box }: CopiedLook, to: MergedRange, keepMerges = false, origin = { row: to.top, col: to.left }): EditBook {
  const [high, wide] = [box.bottom - box.top + 1, box.right - box.left + 1];
  const place = (i: number, start: number, size: number) => (((i - start) % size) + size) % size;
  const styled = from.styles || book.sheets[sheet]!.styles ? setStyles(book, sheet, to.top, to.left, to.bottom, to.right, (_, r, c) => from.styles?.[box.top + place(r, origin.row, high)]?.[box.left + place(c, origin.col, wide)]) : book;
  const s = styled.sheets[sheet]!;
  /** Where lines a to b of the copy (counted in it) come to lie between `first` and `last`; all of the copy's lines make one long piece when `whole`. */
  const pieces = (a: number, b: number, size: number, start: number, first: number, last: number, whole: boolean): [number, number][] => {
    if (whole && a === 0 && b === size - 1) return [[first, last]];
    const out: [number, number][] = [];
    for (let at = first - place(first, start, size); at <= last; at += size) if (at + b >= first && at + a <= last) out.push([at + a, at + b]);
    return out;
  };
  const spread = (m: MergedRange, whole: boolean) =>
    pieces(m.top - box.top, m.bottom - box.top, high, origin.row, to.top, to.bottom, whole).flatMap(([top, bottom]) =>
      pieces(m.left - box.left, m.right - box.left, wide, origin.col, to.left, to.right, whole).map(([left, right]): MergedRange => ({ top, left, bottom, right })),
    );
  /** Where ranges of the copied sheet come to lie; none when they'd be too many pieces. */
  const placed = (list: MergedRange[]) => {
    const out: MergedRange[] = [];
    for (const m of list) {
      const part = within(m, box);
      if (!part) continue;
      for (const p of spread(part, true)) out.push(within(p, to)!);
      if (out.length > MAX_RANGES) return [];
    }
    return out;
  };
  /**
   * Rules: out of the cells pasted over, then the copied cells' ones; one already on this sheet gets more cells.
   * It may have got others since they were copied, so formulas are compared as for the same cell.
   */
  const joined = <T extends CondRule | Validation>(here: T[] | undefined, copied: T[] | undefined): T[] => {
    const kept = rulesOutside(here, to);
    const same = (a: T, b: T) => a.type === b.type && JSON.stringify({ ...ruleFor(a, b.ranges), ranges: 0 }) === JSON.stringify({ ...b, ranges: 0 });
    const added: T[] = [];
    for (const rule of copied ?? []) {
      const ranges = placed(rule.ranges);
      if (!ranges.length) continue;
      const at = kept.findIndex((k) => same(rule, k.from));
      if (at < 0) added.push(ruleFor(rule, joinRanges(ranges)));
      else kept[at] = { from: rule, rule: ruleFor(rule, joinRanges([...(kept[at]!.rule?.ranges ?? []), ...ranges])) };
    }
    return [...added, ...kept.flatMap((k) => k.rule ?? [])].slice(0, MAX_RULES);
  };
  const rules = joined(s.conditional, from.conditional);
  const entries = joined(s.validations, from.validations);
  const merges = keepMerges ? (s.merges ?? []) : [...(s.merges ?? []).filter((m) => !overlaps(m, to)), ...(from.merges ?? [])
          .filter((m) => m.top >= box.top && m.bottom <= box.bottom && m.left >= box.left && m.right <= box.right)
          .flatMap((m) => spread(m, false))
          // Only whole ones.
          .filter((m) => m.top >= to.top && m.bottom <= to.bottom && m.left >= to.left && m.right <= to.right)];
  if (!rules.length && !s.conditional && !entries.length && !s.validations && !merges.length && !s.merges) return styled;
  return withParts(styled, sheet, rules, entries, merges);
}

/** The cells of a box without formatting, merged cells or rules, for cutting. */
export function clearLook(book: EditBook, sheet: number, box: MergedRange): EditBook {
  const plain = book.sheets[sheet]!.styles ? setStyles(book, sheet, box.top, box.left, box.bottom, box.right, () => undefined) : book;
  const s = plain.sheets[sheet]!;
  if (!s.conditional && !s.validations && !s.merges) return plain;
  return withParts(plain, sheet, rulesOutside(s.conditional, box).flatMap((k) => k.rule ?? []), rulesOutside(s.validations, box).flatMap((k) => k.rule ?? []), (s.merges ?? []).filter((m) => !overlaps(m, box)));
}
