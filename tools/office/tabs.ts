/** Hidden sheets of a workbook. Own code. */
import type { Sheet } from "./xlsx";

/** "veryHidden" sheets can only be shown again by a macro in Excel. */
export type SheetState = "hidden" | "veryHidden";

/** The sheet a workbook opens with: the first that isn't hidden (0 when all are, as they are then shown). */
export const firstShown = (sheets: { state?: SheetState }[]): number => Math.max(0, sheets.findIndex((s) => !s.state));

/** One sheet has to be visible: when a file hides all, they are shown. */
export function tidyStates(sheets: Sheet[]): void {
  if (sheets.every((s) => s.state)) for (const s of sheets) delete s.state;
}
