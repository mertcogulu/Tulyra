"use client";

/** The spreadsheet editor's fields for the cells to print and the rows and columns repeated on each page. */
import { useState } from "react";
import { rangeRef, type MergedRange } from "../merges";
import { parseCols, parseRows, type SheetPage } from "../sheet-page";

/** "A1:C5", or "A1" for one cell. */
const cellsText = (m: MergedRange) => rangeRef(m).replace(/^([^:]+):\1$/, "$1");
const letters = (c: number) => rangeRef({ top: 0, left: c, bottom: 0, right: c }).replace(/\d.*$/, "");

type Lines = [number, number];

function LinesField({ id, label, example, error, start, parse, onKeep }: { id: string; label: string; example: string; error: string; start: string; parse: (s: string) => Lines | null | undefined; onKeep: (lines: Lines | null) => void }) {
  const [text, setText] = useState(start);
  const [bad, setBad] = useState(false);
  const keep = () => {
    const next = parse(text);
    setBad(next === undefined);
    if (next !== undefined) onKeep(next);
  };
  return (
    <div>
      <label className="flex min-h-9 items-center gap-2">
        <span>{label}</span>
        <input
          className="input min-h-9 w-20"
          placeholder={example}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onBlur={keep}
          onKeyDown={(e) => {
            if (e.key === "Enter") keep();
          }}
          {...(bad ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {})}
          data-testid={id}
        />
      </label>
      {bad && (
        <p id={`${id}-error`} role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
    </div>
  );
}

export function PrintArea({ ui, page, onArea, onRows, onCols }: { ui: Record<string, string>; page: SheetPage | undefined; onArea: (on: boolean) => void; onRows: (rows: Lines | null) => void; onCols: (cols: Lines | null) => void }) {
  const [rows, cols] = [page?.titleRows, page?.titleCols];
  return (
    <div className="flex flex-wrap items-start gap-3 text-sm">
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
      <LinesField key={`r${rows?.join()}`} id="sheet-print-titles" label={ui.printTitles!} example="1:2" error={ui.printTitlesBad!} start={rows ? `${rows[0] + 1}:${rows[1] + 1}` : ""} parse={parseRows} onKeep={onRows} />
      <LinesField key={`c${cols?.join()}`} id="sheet-print-cols" label={ui.printTitleCols!} example="A:B" error={ui.printTitleColsBad!} start={cols ? `${letters(cols[0])}:${letters(cols[1])}` : ""} parse={parseCols} onKeep={onCols} />
    </div>
  );
}
