"use client";

/** The spreadsheet editor's fields for a sheet's page header and footer, each with a left, a centred and a right part. */
import { useState } from "react";
import { PARTS, type Part } from "../running-text";
import { ownFirst, partOf, runningParts, skipFirst, withPart, withRunning, type SheetRunning } from "../sheet-running";

/** One part; it is kept when the field is left, so that typing is one step of undo. */
function PartField({ label, start, onKeep, id }: { label: string; start: string; onKeep: (text: string) => void; id: string }) {
  const [text, setText] = useState(start);
  const [from, setFrom] = useState(start);
  if (from !== start) {
    setFrom(start);
    setText(start);
  }
  const keep = () => {
    if (text !== start) onKeep(text);
  };
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <input
        className="input min-h-11"
        value={text}
        maxLength={250}
        onChange={(e) => setText(e.target.value)}
        onBlur={keep}
        onKeyDown={(e) => {
          if (e.key === "Enter") keep();
        }}
        autoComplete="off"
        data-testid={id}
      />
    </label>
  );
}

export function RunningFields({ ui, running, onChange }: { ui: Record<string, string>; running: SheetRunning | undefined; onChange: (next: SheetRunning | undefined) => void }) {
  const own = running?.parts.some(([k]) => k.startsWith("first")) && ownFirst(running);
  const set = (name: "oddHeader" | "oddFooter", part: Part, text: string) => onChange(withRunning(running, name, withPart(partOf(running, name), part, text)));
  return (
    <details className="text-sm" data-testid="sheet-running">
      <summary className="cursor-pointer font-semibold">{ui.running}</summary>
      <div className="mt-3 space-y-3">
        {(["header", "footer"] as const).map((kind) => {
          const name = kind === "header" ? "oddHeader" : "oddFooter";
          const { text } = runningParts(partOf(running, name));
          return (
            <div key={kind} className="grid gap-2 sm:grid-cols-3">
              {PARTS.map((part) => {
                const shown = text[part].replace(/\s/g, " ");
                return <PartField key={part} label={ui[`${kind}_${part}`]!} start={shown} onKeep={(t) => set(name, part, t)} id={`sheet-${kind}-${part}`} />;
              })}
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-secondary min-h-11 px-4" onClick={() => set("oddFooter", "center", "{page} / {pages}")} data-testid="sheet-page-numbers">
            {ui.addPageNumbers}
          </button>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={ownFirst(running)} disabled={!running} onChange={(e) => running && onChange(skipFirst(running, e.target.checked))} data-testid="sheet-skip-first" />
            {own ? ui.runningOwnFirst : ui.skipFirst}
          </label>
        </div>
        <p className="text-muted text-xs">{ui.runningHelp}</p>
      </div>
    </details>
  );
}
