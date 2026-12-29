"use client";

/** The spreadsheet editor's panel for names of cells and values: the list, and one to add or change. */
import { Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { goodName, nameFormula, type DefinedName } from "./names";

export function NamesPanel({ ui, names, sheet, selection, onSet, onRemove, onGo, onClose }: { ui: Record<string, string>; names: DefinedName[]; sheet: string; selection: string; onSet: (name: DefinedName) => void; onRemove: (name: string) => void; onGo: (name: string) => void; onClose: () => void }) {
  const [name, setNameText] = useState("");
  /** Until it is typed in, the field follows the selection. */
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<"name" | "cells" | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const cellsRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);
  const save = () => {
    const formula = nameFormula(typed ?? selection, sheet);
    const bad = !goodName(name.trim()) ? "name" : !formula ? "cells" : null;
    setProblem(bad);
    if (bad) return (bad === "name" ? nameRef : cellsRef).current?.focus();
    onSet({ name: name.trim(), formula: formula! });
    setNameText("");
    setTyped(null);
    nameRef.current?.focus();
  };
  const bad = (field: "name" | "cells") => (problem === field ? { "aria-invalid": true as const, "aria-describedby": "sheet-names-error" } : {});
  return (
    <div
      role="group"
      aria-label={ui.names}
      className="bg-surface-2 flex items-start gap-2 rounded-lg p-2 text-sm"
      data-testid="sheet-names"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="min-w-0 flex-1 space-y-3">
        <form
          className="flex flex-wrap items-end gap-x-3 gap-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label className="flex max-w-full flex-col gap-1">
            <span>{ui.nameField}</span>
            <input
              ref={nameRef}
              className="input min-h-9 w-44 max-w-full"
              value={name}
              onChange={(e) => {
                setNameText(e.target.value);
                setProblem(null);
              }}
              {...bad("name")}
              data-testid="sheet-names-name"
            />
          </label>
          <label className="flex max-w-full flex-col gap-1">
            <span>{ui.nameCells}</span>
            <input
              ref={cellsRef}
              className="input min-h-9 w-52 max-w-full font-mono"
              value={typed ?? selection}
              onChange={(e) => {
                setTyped(e.target.value);
                setProblem(null);
              }}
              {...bad("cells")}
              data-testid="sheet-names-cells"
            />
          </label>
          <button type="submit" className="btn btn-secondary min-h-9 px-3 text-sm" data-testid="sheet-names-save">
            {ui.nameSave}
          </button>
        </form>
        {problem && (
          <p id="sheet-names-error" role="alert" className="text-danger">
            {problem === "name" ? ui.nameBad : ui.nameCellsBad}
          </p>
        )}
        {names.length ? (
          <ul className="max-h-60 space-y-1 overflow-y-auto" aria-label={ui.names} data-testid="sheet-names-list">
            {names.map((x) => (
              <li key={x.name} className="flex items-center gap-2">
                <button type="button" className="hover:bg-surface min-h-9 min-w-0 flex-1 truncate rounded-md px-2 text-left" onClick={() => onGo(x.name)}>
                  <span className="font-semibold">{x.name}</span> <span className="text-muted font-mono">{x.formula}</span>
                </button>
                <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0" onClick={() => onRemove(x.name)} aria-label={(ui.nameRemove ?? "").replace("{name}", () => x.name)} title={(ui.nameRemove ?? "").replace("{name}", () => x.name)}>
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">{ui.nameNone}</p>
        )}
      </div>
      <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0" onClick={onClose} aria-label={ui.nameClose} title={ui.nameClose}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
