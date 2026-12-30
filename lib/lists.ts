/**
 * Work on lists of any length. `Math.max(...list)` and `list.push(...items)` hand every item to a call as an argument,
 * and browsers refuse a call with more than about 125,000 of them ("Maximum call stack size exceeded").
 */

/** The largest number, or `start` when none is larger. */
export function largest(numbers: Iterable<number>, start = -Infinity): number {
  let best = start;
  for (const n of numbers) if (n > best) best = n;
  return best;
}

/** The smallest number, or `start` when none is smaller. */
export function smallest(numbers: Iterable<number>, start = Infinity): number {
  let best = start;
  for (const n of numbers) if (n < best) best = n;
  return best;
}

/** Adds every item to the end of the list. */
export function append<T>(list: T[], items: Iterable<T>): void {
  for (const x of items) list.push(x);
}

/** The most cells in a row. */
export function widestRow(rows: readonly { length: number }[], start = 0): number {
  let best = start;
  for (const r of rows) if (r.length > best) best = r.length;
  return best;
}
