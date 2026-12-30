"use client";

/** The spreadsheet editor's panel for conditional formatting: the sheet's rules, and fields to add or change one. */
import { useI18n } from "@/components/layout/I18nProvider";
import { ArrowDown, ArrowUp, Pencil, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { format } from "@/lib/i18n/format";
import type { CondRule } from "../conditional";
import { anchorOf } from "../conditional";
import { canStop, COND_BARS, COND_ICONS, COND_SCALES, CONDITIONS, draftOf, moveRule, parseRanges, rangesText, ruleOf, valuesOf, wantsLook, type CondDraft, type Condition, type CondProblem } from "./cond-edit";
import { typedFields } from "./typed";
import { CondIcon } from "./CondIcon";
import { cellName } from "./formula";
import { DEFAULT_ICONS } from "./icons";

/** The most rules listed; a file may have thousands. */
const LISTED = 100;
const EMPTY: CondRule[] = [];

export function ConditionalPanel({ ui, rules = EMPTY, names, selection, onChange, onClose }: { ui: Record<string, string>; rules?: CondRule[]; names?: ReadonlySet<string>; selection: string; onChange: (rules: CondRule[]) => void; onClose: () => void }) {
  const fresh = (): CondDraft => ({ range: selection, condition: "greaterThan", a: "", b: "", look: "red" });
  const [draft, setDraft] = useState<CondDraft>(fresh);
  // The rule being changed, itself: the list may change under the panel (undo).
  const [editing, setEditing] = useState<CondRule | null>(null);
  const [problem, setProblem] = useState<CondProblem | null>(null);
  const firstRef = useRef<HTMLSelectElement>(null);
  useEffect(() => firstRef.current?.focus(), []);
  // The button that moved a rule goes on being the focused one, at the rule's new place.
  const listRef = useRef<HTMLUListElement>(null);
  const movedRef = useRef<{ to: number; by: -1 | 1 } | null>(null);
  useEffect(() => {
    const moved = movedRef.current;
    movedRef.current = null;
    if (!moved) return;
    const button = (way: string) => listRef.current?.querySelector<HTMLButtonElement>(`[data-testid="sheet-cf-${way}-${moved.to}"]:enabled`);
    const [same, other] = moved.by < 0 ? ["up", "down"] : ["down", "up"];
    (button(same!) ?? button(other!))?.focus();
  }, [rules]);
  const move = (i: number, by: -1 | 1) => {
    movedRef.current = { to: i + by, by };
    onChange(moveRule(rules, i, by));
  };
  const { locale } = useI18n();
  const at = editing ? rules.indexOf(editing) : -1;
  const from = at >= 0 ? editing! : undefined;
  const change = (d: Partial<CondDraft>) => {
    setDraft((x) => ({ ...x, ...d }));
    setProblem(null);
  };
  const label = (c: Condition) => ui[`cf_${c}`]!;
  const describe = (rule: CondRule) => {
    const d = draftOf(rule);
    if (!d) return ui.cfOther!;
    return [label(d.condition), valuesOf(d.condition) ? d.a : "", valuesOf(d.condition) === 2 ? `– ${d.b}` : ""].filter(Boolean).join(" ");
  };
  const looks = wantsLook(draft.condition);
  const start = parseRanges(draft.range);
  const first = start ? anchorOf(start) : null;
  const done = () => {
    setEditing(null);
    setProblem(null);
    setDraft(fresh());
  };
  const save = () => {
    const compares = valuesOf(draft.condition) > 0 && !["formula", "top", "bottom", "contains", "notContains"].includes(draft.condition);
    const rule = ruleOf(compares ? typedFields(draft, (from && draftOf(from)) ?? { a: "", b: "" }, locale) : draft, from, names);
    if (typeof rule === "string") return setProblem(rule);
    // A new rule comes first, as in Excel.
    onChange(from ? rules.map((r, i) => (i === at ? rule : r)) : [rule, ...rules]);
    done();
  };
  const sample = (rule: CondRule) => {
    const colors = rule.colors ?? [];
    return colors.length > 1 ? { background: `linear-gradient(90deg, ${colors.map((c) => `#${c}`).join(", ")})` } : { background: colors[0] ? `#${colors[0]}` : rule.look?.fill ? `#${rule.look.fill}` : "#ffffff", color: rule.look?.color ? `#${rule.look.color}` : "#000000", fontWeight: rule.look?.bold ? 700 : undefined, textDecorationLine: rule.look?.strike ? "line-through" : undefined };
  };
  const bad = (p: CondProblem[]) => (problem && p.includes(problem) ? { "aria-invalid": true as const, "aria-describedby": "sheet-cf-error" } : {});
  const values = valuesOf(draft.condition);
  const valueLabel = draft.condition === "formula" ? ui.cfFormula : draft.condition === "top" || draft.condition === "bottom" ? ui.cfCount : draft.condition === "contains" || draft.condition === "notContains" ? ui.cfText : values === 2 ? ui.cfFrom : ui.cfValue;

  return (
    <div
      role="group"
      aria-label={ui.cfTitle}
      className="bg-surface-2 flex items-start gap-2 rounded-lg p-2 text-sm"
      data-testid="sheet-cf"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="min-w-0 flex-1 space-y-3">
        <p className="font-semibold">{ui.cfTitle}</p>
        <form
          className="flex flex-wrap items-end gap-x-3 gap-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label className="flex max-w-full flex-col gap-1">
            <span>{ui.cfWhen}</span>
            <select
              ref={firstRef}
              className="input min-h-9 max-w-full"
              value={draft.condition}
              onChange={(e) => {
                const condition = e.target.value as Condition;
                const same = wantsLook(condition) === looks;
                change({ condition, ...(same ? {} : { look: Object.keys(wantsLook(condition))[0]! }), ...((condition === "top" || condition === "bottom") && !/^\d+$/.test(draft.a) ? { a: "10" } : {}) });
              }}
              data-testid="sheet-cf-condition"
            >
              {CONDITIONS.map((c) => (
                <option key={c} value={c}>
                  {label(c)}
                </option>
              ))}
            </select>
          </label>
          {values > 0 && (
            <label className={`flex max-w-full flex-col gap-1 ${draft.condition === "formula" ? "w-72" : "w-36"}`}>
              <span>{valueLabel}</span>
              <input className="input min-h-9 w-full" value={draft.a} onChange={(e) => change({ a: e.target.value })} spellCheck={false} autoComplete="off" data-testid="sheet-cf-a" {...bad(["value", "formula", "rank"])} />
            </label>
          )}
          {values > 1 && (
            <label className="flex w-36 max-w-full flex-col gap-1">
              <span>{ui.cfTo}</span>
              <input className="input min-h-9 w-full" value={draft.b} onChange={(e) => change({ b: e.target.value })} spellCheck={false} autoComplete="off" data-testid="sheet-cf-b" {...bad(["value", "formula"])} />
            </label>
          )}
          <label className="flex max-w-full flex-col gap-1">
            <span>{draft.condition === "scale" || draft.condition === "bar" ? ui.cfColors : draft.condition === "icons" ? ui.cfIcons : ui.cfLook}</span>
            <select className="input min-h-9 max-w-full" value={draft.look} onChange={(e) => change({ look: e.target.value })} data-testid="sheet-cf-look">
              {Object.keys(looks).map((k) => (
                <option key={k} value={k}>
                  {ui[`${looks === COND_SCALES ? "cfScale" : looks === COND_BARS ? "cfBar" : looks === COND_ICONS ? "cfIcon" : "cfLook"}_${k}`]}
                </option>
              ))}
              {(draft.look === "own" || (from && draftOf(from)?.look === "own" && wantsLook(draftOf(from)!.condition) === looks)) && <option value="own">{ui.cfLookOwn}</option>}
            </select>
          </label>
          <label className="flex w-44 max-w-full flex-col gap-1">
            <span>{ui.cfRange}</span>
            <input className="input min-h-9 w-full font-mono" value={draft.range} onChange={(e) => change({ range: e.target.value })} spellCheck={false} autoComplete="off" data-testid="sheet-cf-range" {...bad(["range"])} />
          </label>
          <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={() => change({ range: selection })} disabled={draft.range === selection} data-testid="sheet-cf-selection">
            {ui.cfSelection}
          </button>
          {canStop(draft.condition) && (
            <label className="flex min-h-9 items-center gap-2">
              <input type="checkbox" checked={!!draft.stop} onChange={(e) => change({ stop: e.target.checked || undefined })} data-testid="sheet-cf-stop" />
              <span>{ui.cfStop}</span>
            </label>
          )}
          <button type="submit" className="btn btn-secondary min-h-9 px-3 text-sm" data-testid="sheet-cf-save">
            {from ? ui.cfSave : ui.cfAdd}
          </button>
          {from && (
            <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={done} data-testid="sheet-cf-cancel">
              {ui.cfCancel}
            </button>
          )}
          {draft.condition === "formula" && first && <span className="text-muted w-full text-xs">{format(ui.cfFormulaHint!, { cell: cellName(first.row, first.col) })}</span>}
          {problem && (
            <span id="sheet-cf-error" className="text-danger w-full" role="alert" data-testid="sheet-cf-error">
              {ui[`cfBad_${problem}`]}
            </span>
          )}
        </form>
        {rules.length === 0 ? (
          <p className="text-muted">{ui.cfNone}</p>
        ) : (
          <ul ref={listRef} className="max-h-48 space-y-1 overflow-auto" tabIndex={0} aria-label={ui.cfRules} data-testid="sheet-cf-rules">
            {rules.slice(0, LISTED).map((rule, i) => {
              const text = `${describe(rule)}, ${rangesText(rule.ranges.slice(0, 5))}${rule.ranges.length > 5 ? " …" : ""}${rule.stop ? ` (${ui.cfStops})` : ""}`;
              return (
                <li key={i} className="flex flex-wrap items-center justify-end gap-x-2">
                  <span className="inline-flex h-6 w-14 shrink-0 items-center justify-center rounded border border-[var(--color-border)] text-xs" style={sample(rule)} aria-hidden="true">
                    {rule.type === "iconSet" ? rule.steps?.map((_, k) => <CondIcon key={k} set={rule.attrs.iconSet ?? DEFAULT_ICONS} index={rule.attrs.reverse === "1" || rule.attrs.reverse === "true" ? rule.steps!.length - 1 - k : k} size={10} />) : rule.colors ? "" : "123"}
                  </span>
                  <span className="min-w-40 flex-1 [overflow-wrap:anywhere]">
                    {text}
                  </span>
                  <span className="flex shrink-0">
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                    aria-label={format(ui.cfUp!, { rule: text })}
                    title={ui.cfUpShort}
                    data-testid={`sheet-cf-up-${i}`}
                  >
                    <ArrowUp size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0"
                    disabled={i === rules.length - 1}
                    onClick={() => move(i, 1)}
                    aria-label={format(ui.cfDown!, { rule: text })}
                    title={ui.cfDownShort}
                    data-testid={`sheet-cf-down-${i}`}
                  >
                    <ArrowDown size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0"
                    disabled={!draftOf(rule)}
                    onClick={() => {
                      setEditing(rule);
                      setDraft(draftOf(rule)!);
                      setProblem(null);
                      firstRef.current?.focus();
                    }}
                    aria-label={format(ui.cfEdit!, { rule: text })}
                    title={ui.cfEditShort}
                    data-testid={`sheet-cf-edit-${i}`}
                  >
                    <Pencil size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0"
                    onClick={() => {
                      if (rule === from) done();
                      onChange(rules.filter((_, k) => k !== i));
                    }}
                    aria-label={format(ui.cfRemove!, { rule: text })}
                    title={ui.cfRemoveShort}
                    data-testid={`sheet-cf-remove-${i}`}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                  </span>
                </li>
              );
            })}
            {rules.length > LISTED && <li className="text-muted">{format(ui.cfMore!, { count: rules.length - LISTED })}</li>}
          </ul>
        )}
      </div>
      <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0" onClick={onClose} aria-label={ui.cfClose} title={ui.cfClose} data-testid="sheet-cf-close">
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
