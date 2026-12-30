/** What goes along with copied cells besides their contents: formatting, merged cells and rules of conditional formatting. Own code, unit-tested. */
import { anchorOf, mapRule, MAX_RULES, type CondRule } from "../conditional";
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
function ruleFor(rule: CondRule, ranges: MergedRange[]): CondRule {
  const [old, now] = [anchorOf(rule.ranges), anchorOf(ranges)];
  const [dr, dc] = [now.row - old.row, now.col - old.col];
  return { ...(dr || dc ? mapRule(rule, (f) => shiftFormula(f, dr, dc)) : rule), ranges };
}

/** A sheet's rules with the cells of a box taken out of them. */
const rulesOutside = (rules: CondRule[] | undefined, box: MergedRange) =>
  (rules ?? []).flatMap((rule) => {
    if (!rule.ranges.some((m) => overlaps(m, box))) return [{ rule, from: rule }];
    const ranges = rule.ranges.flatMap((m) => outside(m, box));
    return [{ rule: ranges.length ? ruleFor(rule, ranges) : null, from: rule }];
  });

function withParts(book: EditBook, sheet: number, conditional: CondRule[], merges: MergedRange[]): EditBook {
  const next: EditSheet = { ...book.sheets[sheet]! };
  if (conditional.length) next.conditional = conditional;
  else delete next.conditional;
  if (merges.length) next.merges = merges;
  else delete next.merges;
  return { ...book, sheets: book.sheets.map((s, i) => (i === sheet ? next : s)) };
}

/**
 * The look of copied cells given to those of `to`, in place of their own. A copy one row high or one
 * column wide is repeated to fill `to`; otherwise `to` is as big as the copy.
 */
export function pasteLook(book: EditBook, sheet: number, { sheet: from, box }: CopiedLook, to: MergedRange, keepMerges = false): EditBook {
  const [high, wide] = [box.bottom - box.top + 1, box.right - box.left + 1];
  const styled = from.styles || book.sheets[sheet]!.styles ? setStyles(book, sheet, to.top, to.left, to.bottom, to.right, (_, r, c) => from.styles?.[box.top + ((r - to.top) % high)]?.[box.left + ((c - to.left) % wide)]) : book;
  const s = styled.sheets[sheet]!;
  const there = (m: MergedRange): MergedRange | null =>
    within(
      {
        top: to.top + (high === 1 ? 0 : m.top - box.top),
        bottom: high === 1 ? to.bottom : to.top + m.bottom - box.top,
        left: to.left + (wide === 1 ? 0 : m.left - box.left),
        right: wide === 1 ? to.right : to.left + m.right - box.left,
      },
      to,
    );
  const placed = (list: MergedRange[]) => list.flatMap((m) => within(m, box) ?? []).flatMap((m) => there(m) ?? []);
  // Rules: out of the cells pasted over, then the copied cells' ones; a rule already on this sheet gets more cells.
  const kept = rulesOutside(s.conditional, to);
  // The same rule may have got other cells since they were copied: its formulas are compared as for the same cell.
  const same = (a: CondRule, b: CondRule) => a.type === b.type && JSON.stringify({ ...ruleFor(a, b.ranges), ranges: 0 }) === JSON.stringify({ ...b, ranges: 0 });
  const added: CondRule[] = [];
  for (const rule of from.conditional ?? []) {
    const ranges = placed(rule.ranges);
    if (!ranges.length) continue;
    const at = kept.findIndex((k) => same(rule, k.from));
    if (at < 0) added.push(ruleFor(rule, joinRanges(ranges)));
    else kept[at] = { from: rule, rule: ruleFor(rule, joinRanges([...(kept[at]!.rule?.ranges ?? []), ...ranges])) };
  }
  const rules = [...added, ...kept.flatMap((k) => k.rule ?? [])].slice(0, MAX_RULES);
  const merges = keepMerges ? (s.merges ?? []) : [...(s.merges ?? []).filter((m) => !overlaps(m, to)), ...(high === 1 && wide === 1 ? [] : (from.merges ?? []).filter((m) => m.top >= box.top && m.bottom <= box.bottom && m.left >= box.left && m.right <= box.right).flatMap((m) => there(m) ?? []))];
  if (!rules.length && !s.conditional && !merges.length && !s.merges) return styled;
  return withParts(styled, sheet, rules, merges);
}

/** The cells of a box without formatting, merged cells or rules, for cutting. */
export function clearLook(book: EditBook, sheet: number, box: MergedRange): EditBook {
  const plain = book.sheets[sheet]!.styles ? setStyles(book, sheet, box.top, box.left, box.bottom, box.right, () => undefined) : book;
  const s = plain.sheets[sheet]!;
  if (!s.conditional && !s.merges) return plain;
  return withParts(plain, sheet, rulesOutside(s.conditional, box).flatMap((k) => k.rule ?? []), (s.merges ?? []).filter((m) => !overlaps(m, box)));
}
