/**
 * Grouped rows and columns (Excel's outlines): each line's level, from which the groups follow. A group is closed
 * when all its lines are hidden; that isn't stored apart. Own code.
 */
export interface Outline {
  /** Each row's and column's level, 0 for none; none after the last one in a group. */
  rows?: number[];
  cols?: number[];
  /** Groups are opened and closed at the line before them, not after. */
  above?: true;
  left?: true;
}
export type Axis = "row" | "col";
export interface LineGroup {
  from: number;
  to: number;
  level: number;
}

/** The deepest level Excel has. */
export const MAX_LEVEL = 7;
const KEY = { row: "rows", col: "cols" } as const;
const BEFORE = { row: "above", col: "left" } as const;

const tidyLevels = (levels: number[] | undefined, max: number) => {
  const out = Array.from({ length: Math.min(levels?.length ?? 0, max) }, (_, i) => Math.max(0, Math.min(MAX_LEVEL, Math.trunc(levels![i] ?? 0) || 0)));
  let end = out.length;
  while (end > 0 && !out[end - 1]) end--;
  return end ? out.slice(0, end) : undefined;
};

/** The outline without what says nothing; undefined when no line is in a group. */
export function tidyOutline(o: Outline | undefined, rows: number, cols: number): Outline | undefined {
  const [r, c] = [tidyLevels(o?.rows, rows), tidyLevels(o?.cols, cols)];
  if (!r && !c) return undefined;
  return { ...(r ? { rows: r } : {}), ...(c ? { cols: c } : {}), ...(r && o!.above ? { above: true as const } : {}), ...(c && o!.left ? { left: true as const } : {}) };
}

/** Runs of lines at each level or deeper, outer groups first; one that has the same lines as another is left out. */
export function lineGroups(levels: number[] | undefined): LineGroup[] {
  const out: LineGroup[] = [];
  const seen = new Set<string>();
  const top = levels?.reduce((a, b) => Math.max(a, b), 0) ?? 0;
  for (let level = 1; level <= top; level++)
    for (let i = 0; i < levels!.length; i++) {
      if (levels![i]! < level) continue;
      const from = i;
      while (i + 1 < levels!.length && levels![i + 1]! >= level) i++;
      const key = `${from}:${i}`;
      if (!seen.has(key)) out.push({ from, to: i, level });
      seen.add(key);
    }
  return out;
}

/** The outer group opened and closed at each line, by that line. */
export function groupsByLine(o: Outline | undefined, axis: Axis): Map<number, LineGroup> {
  const out = new Map<number, LineGroup>();
  for (const g of lineGroups(o?.[KEY[axis]])) {
    const at = o![BEFORE[axis]] ? g.from - 1 : g.to + 1;
    if (at >= 0 && !out.has(at)) out.set(at, g);
  }
  return out;
}

/** Whether all lines of a group are hidden. */
export function isClosed(g: LineGroup, hidden: { has(i: number): boolean }): boolean {
  for (let i = g.from; i <= g.to; i++) if (!hidden.has(i)) return false;
  return true;
}

/** The lines at which a closed group is opened, as files mark them. */
export function closedAt(o: Outline | undefined, axis: Axis, hidden: { has(i: number): boolean }): Set<number> {
  const out = new Set<number>();
  for (const g of lineGroups(o?.[KEY[axis]])) if (isClosed(g, hidden)) out.add(o![BEFORE[axis]] ? g.from - 1 : g.to + 1);
  return out;
}

/** Lines put a level deeper (1) or taken out of one (-1). */
export function shiftLevels(o: Outline | undefined, axis: Axis, from: number, to: number, step: 1 | -1): Outline {
  const levels = (o?.[KEY[axis]] ?? []).slice();
  while (levels.length <= to) levels.push(0);
  for (let i = from; i <= to; i++) levels[i] = Math.max(0, Math.min(MAX_LEVEL, levels[i]! + step));
  return { ...o, [KEY[axis]]: levels };
}

/** The outline after lines are inserted at `at` or, with a negative count, deleted there; ones inserted within a group join it. */
export function moveOutline(o: Outline | undefined, axis: Axis, at: number, count: number): Outline | undefined {
  const levels = o?.[KEY[axis]];
  if (!levels || at >= levels.length) return o;
  const out = levels.slice(0, at);
  if (count > 0) for (let i = 0; i < count; i++) out.push(at ? Math.min(levels[at - 1]!, levels[at]!) : 0);
  for (let i = count > 0 ? at : at - count; i < levels.length; i++) out.push(levels[i]!);
  return { ...o, [KEY[axis]]: out };
}

/** Rows or columns of an ODS table, in elements for its groups and for the lines repeated on each page. */
export function groupedLines(lines: string[], header: [number, number] | undefined, levels: number[] | undefined, hidden: { has(i: number): boolean }, axis: "row" | "column"): string {
  const [head, group] = [`table:table-header-${axis}s`, `table:table-${axis}-group`];
  const out: string[] = [];
  let depth = 0;
  let inHead = false;
  const endHead = () => {
    if (inHead) out.push(`</${head}>`);
    inHead = false;
  };
  lines.forEach((line, i) => {
    const level = levels?.[i] ?? 0;
    const heads = !!header && i >= header[0] && i <= header[1];
    // A header can't hold groups, so it is in parts where one starts or ends.
    if (!heads || level !== depth) endHead();
    for (; depth > level; depth--) out.push(`</${group}>`);
    while (depth < level) {
      depth++;
      let to = i;
      while ((levels![to + 1] ?? 0) >= depth && to + 1 < lines.length) to++;
      out.push(`<${group}${isClosed({ from: i, to, level: depth }, hidden) ? ' table:display="false"' : ""}>`);
    }
    if (heads && !inHead) {
      out.push(`<${head}>`);
      inHead = true;
    }
    out.push(line);
  });
  endHead();
  for (; depth > 0; depth--) out.push(`</${group}>`);
  return out.join("");
}
