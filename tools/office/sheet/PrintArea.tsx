"use client";

/** The spreadsheet editor's fields for the cells to print and the rows repeated on each page. */
import { useState } from "react";
import { rangeRef, type MergedRange } from "../merges";
import { parseRows, type SheetPage } from "../sheet-page";

/** "A1:C5", or "A1" for one cell. */
const cellsText = (m: MergedRange) => rangeRef(m).replace(/^([^:]+):\1$/, "$1");

export function PrintArea({ ui, page, onArea, onRows }: { ui: Record<string, string>; page: SheetPage | undefined; onArea: (on: boolean) => void; onRows: (rows: [number, number] | null) => void }) {
  const [rows, setRows] = useState(page?.titleRows ? page.titleRows.map((r) => r + 1).join(":") : "");
  const [bad, setBad] = useState(false);
  const keep = () => {
    const next = parseRows(rows);
    setBad(next === undefined);
    if (next !== undefined) onRows(next);
  };
  return (
    <>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          <span data-testid="sheet-print-area">{page?.areas ? ui.printAreaIs!.replace("{cells}", () => page.areas!.slice(0, 5).map(cellsText).join(", ") + (page.areas!.length > 5 ? " …" : "")) : ui.printAreaAll}</span>
          <button type="button" className="btn btn-ghost min-h-9 px-2 text-sm" onClick={() => onArea(true)} data-testid="sheet-print-area-set">
            {ui.printAreaSet}
          </button>
          {page?.areas && (
            <button type="button" className="btn btn-ghost min-h-9 px-2 text-sm" onClick={() => onArea(false)} data-testid="sheet-print-area-clear">
              {ui.printAreaClear}
            </button>
          )}
        </div>
        <label className="flex min-h-9 items-center gap-2">
          <span>{ui.printTitles}</span>
          <input
            className="input min-h-9 w-20"
            placeholder="1:2"
            value={rows}
            onChange={(e) => {
              setRows(e.target.value);
              setBad(false);
            }}
            onBlur={keep}
            onKeyDown={(e) => {
              if (e.key === "Enter") keep();
            }}
            {...(bad ? { "aria-invalid": true, "aria-describedby": "sheet-print-titles-error" } : {})}
            data-testid="sheet-print-titles"
          />
        </label>
      </div>
      {bad && (
        <p id="sheet-print-titles-error" role="alert" className="text-danger text-sm">
          {ui.printTitlesBad}
        </p>
      )}
    </>
  );
}
