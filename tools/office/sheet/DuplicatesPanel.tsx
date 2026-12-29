"use client";

/** The spreadsheet editor's panel for removing rows that repeat others: which columns are compared, and how many rows that finds. */
import { useEffect, useMemo, useRef, useState } from "react";
import { format } from "@/lib/i18n/format";
import { duplicateRows, looksLikeHeader, type Range } from "./sort";
import type { Scalar } from "./formula";

export interface DuplicatesPanelProps {
  ui: Record<string, string>;
  range: Range;
  /** The range as shown, "A1:D9". */
  name: string;
  cells: string[][];
  value: (row: number, col: number) => Scalar;
  /** A column's name, by its title when the first row is a header. */
  columnName: (col: number, header: boolean) => string;
  /** Whether merged cells are in the rows. */
  merged: (rows: Range) => boolean;
  number: (n: number) => string;
  cancel: string;
  onRemove: (rows: Range, gone: number[]) => void;
  onClose: () => void;
}

export function DuplicatesPanel({ ui, range, name, cells, value, columnName, merged, number, cancel, onRemove, onClose }: DuplicatesPanelProps) {
  const [header, setHeader] = useState(() => looksLikeHeader(cells, range, value));
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const headerRef = useRef<HTMLInputElement>(null);
  useEffect(() => headerRef.current?.focus(), []);
  const cols = useMemo(() => Array.from({ length: range.right - range.left + 1 }, (_, i) => range.left + i), [range]);
  const rows = useMemo(() => (header ? { ...range, top: range.top + 1 } : range), [range, header]);
  const gone = useMemo(() => duplicateRows(rows, cols.filter((c) => !off.has(c)), value), [rows, cols, off, value]);
  const blocked = merged(rows);
  return (
    <form
      aria-label={ui.dupTitle}
      className="bg-surface-2 space-y-2 rounded-lg p-2 text-sm"
      data-testid="sheet-duplicates"
      onSubmit={(e) => {
        e.preventDefault();
        if (gone.length && !blocked) onRemove(rows, gone);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-medium">{format(ui.dupRange!, { range: name })}</span>
        <label className="flex min-h-8 items-center gap-2">
          <input ref={headerRef} type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} className="size-4 accent-[var(--color-accent)]" data-testid="sheet-duplicates-header" />
          {ui.sortHeader}
        </label>
      </div>
      <fieldset>
        <legend className="mb-1">{ui.dupColumns}</legend>
        <div className="flex max-h-40 flex-wrap gap-x-4 overflow-auto" data-testid="sheet-duplicates-columns">
          {cols.map((c) => (
            <label key={c} className="flex min-h-8 items-center gap-2">
              <input
                type="checkbox"
                checked={!off.has(c)}
                onChange={(e) => {
                  const next = new Set(off);
                  if (e.target.checked) next.delete(c);
                  else next.add(c);
                  setOff(next);
                }}
                className="size-4 accent-[var(--color-accent)]"
              />
              {columnName(c, header)}
            </label>
          ))}
        </div>
      </fieldset>
      <p role="status" data-testid="sheet-duplicates-found">
        {off.size === cols.length ? ui.dupNoColumn : gone.length ? format(ui.dupFound!, { count: number(gone.length), total: number(rows.bottom - rows.top + 1) }) : ui.dupNone}
      </p>
      {blocked && (
        <p className="text-danger" role="alert">
          {ui.sortMerged}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary min-h-9 px-3 text-sm" disabled={!gone.length || blocked} data-testid="sheet-duplicates-remove">
          {ui.dupRemove}
        </button>
        <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={onClose} data-testid="sheet-duplicates-cancel">
          {cancel}
        </button>
      </div>
    </form>
  );
}
