"use client";

/** The spreadsheet editor's panel for what may be entered in the selected cells: a list to choose from, or limits. */
import { useI18n } from "@/components/layout/I18nProvider";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Validation } from "../validation";
import { OPERATORS } from "../validation";
import { typedFields } from "./typed";
import { ENTRY_TYPES, entryDraft, entryRule, takesTwo, type EntryDraft, type EntryProblem } from "./validate";

export function EntryPanel({ ui, rule, names, row, col, onChange, onClose }: { ui: Record<string, string>; rule: Validation | undefined; names?: ReadonlySet<string>; row: number; col: number; onChange: (rule: Omit<Validation, "ranges"> | null) => void; onClose: () => void }) {
  const { locale } = useI18n();
  const [draft, setDraft] = useState<EntryDraft>(() => entryDraft(rule, row, col));
  const [problem, setProblem] = useState<EntryProblem | null>(null);
  const firstRef = useRef<HTMLSelectElement>(null);
  useEffect(() => firstRef.current?.focus(), []);
  const change = (d: Partial<EntryDraft>) => {
    setDraft((x) => ({ ...x, ...d }));
    setProblem(null);
  };
  const limits = !["none", "list", "custom"].includes(draft.type);
  const save = () => {
    const next = entryRule(limits ? typedFields(draft, entryDraft(rule, row, col), locale) : draft, rule, names);
    if (typeof next === "string") return setProblem(next);
    // Anything allowed, and no hint: no rule.
    onChange(next.type === "none" && !next.prompt ? null : next);
    onClose();
  };
  const two = takesTwo(draft);
  const bad = problem ? { "aria-invalid": true as const, "aria-describedby": "sheet-dv-error" } : {};
  return (
    <div
      role="group"
      aria-label={ui.dvTitle}
      className="bg-surface-2 flex items-start gap-2 rounded-lg p-2 text-sm"
      data-testid="sheet-dv"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <form
        className="min-w-0 flex-1 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="font-semibold">{ui.dvTitle}</p>
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <label className="flex max-w-full flex-col gap-1">
            <span>{ui.dvAllow}</span>
            <select ref={firstRef} className="input min-h-9 max-w-full" value={draft.type} onChange={(e) => change({ type: e.target.value as EntryDraft["type"], a: "", b: "" })} data-testid="sheet-dv-type">
              {ENTRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ui[`dv_${t}`]}
                </option>
              ))}
            </select>
          </label>
          {limits && (
            <label className="flex max-w-full flex-col gap-1">
              <span>{ui.dvIs}</span>
              <select className="input min-h-9 max-w-full" value={draft.operator} onChange={(e) => change({ operator: e.target.value as EntryDraft["operator"] })} data-testid="sheet-dv-operator">
                {OPERATORS.map((o) => (
                  <option key={o} value={o}>
                    {ui[`cf_${o}`]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {draft.type !== "none" && (
            <label className={`flex max-w-full flex-col gap-1 ${limits ? "w-40" : "w-80"}`}>
              <span>{draft.type === "list" ? ui.dvItems : draft.type === "custom" ? ui.cfFormula : two ? ui.cfFrom : ui.cfValue}</span>
              <input className="input min-h-9 w-full" value={draft.a} onChange={(e) => change({ a: e.target.value })} placeholder={draft.type === "date" ? "2026-01-31" : draft.type === "time" ? "09:00:00" : undefined} spellCheck={false} autoComplete="off" data-testid="sheet-dv-a" {...bad} />
            </label>
          )}
          {two && (
            <label className="flex w-40 max-w-full flex-col gap-1">
              <span>{ui.cfTo}</span>
              <input className="input min-h-9 w-full" value={draft.b} onChange={(e) => change({ b: e.target.value })} spellCheck={false} autoComplete="off" data-testid="sheet-dv-b" {...bad} />
            </label>
          )}
          {draft.type !== "none" && (
            <label className="flex max-w-full flex-col gap-1">
              <span>{ui.dvOther}</span>
              <select className="input min-h-9 max-w-full" value={draft.lenient ? "keep" : "refuse"} onChange={(e) => change({ lenient: e.target.value === "keep" })} data-testid="sheet-dv-other">
                <option value="refuse">{ui.dvRefuse}</option>
                <option value="keep">{ui.dvKeep}</option>
              </select>
            </label>
          )}
          {draft.type !== "none" && (
            <label className="flex w-72 max-w-full flex-col gap-1">
              <span>{ui.dvError}</span>
              <input className="input min-h-9 w-full" value={draft.error} maxLength={255} onChange={(e) => change({ error: e.target.value })} data-testid="sheet-dv-message" />
            </label>
          )}
          <label className="flex w-72 max-w-full flex-col gap-1">
            <span>{ui.dvPrompt}</span>
            <input className="input min-h-9 w-full" value={draft.prompt} maxLength={255} onChange={(e) => change({ prompt: e.target.value })} data-testid="sheet-dv-prompt" />
          </label>
          <button type="submit" className="btn btn-secondary min-h-9 px-3 text-sm" data-testid="sheet-dv-save">
            {ui.dvSave}
          </button>
          {rule && (
            <button
              type="button"
              className="btn btn-ghost min-h-9 px-3 text-sm"
              onClick={() => {
                onChange(null);
                onClose();
              }}
              data-testid="sheet-dv-remove"
            >
              {ui.dvRemove}
            </button>
          )}
        </div>
        {draft.type === "list" && <p className="text-muted text-xs">{ui.dvListHint}</p>}
        {problem && (
          <p id="sheet-dv-error" className="text-danger" role="alert" data-testid="sheet-dv-error">
            {ui[`dvBad_${problem}`]}
          </p>
        )}
      </form>
      <button type="button" className="btn btn-ghost min-h-9 px-2" aria-label={ui.dvClose} title={ui.dvClose} onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
