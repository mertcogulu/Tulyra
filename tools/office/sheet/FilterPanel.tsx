"use client";

/** The spreadsheet editor's panel for one column of a filter: values to tick, one or two comparisons, the highest and lowest, averages, a period or a colour. */
import { finder } from "@/lib/letter-case";
import { X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { AUTO_TEXT, DATE_PERIODS, type FilterColumn } from "../filter";
import { draftColumn, FILTER_KINDS, filterDraft, isColor, isTest, isTop, MAX_ITEMS, TEST_KINDS, type FilterDraft, type FilterItem, type FilterKind } from "./filter";
import { typedFields } from "./typed";

/** Most values listed at once; searching finds the others. */
const LISTED = 300;

export interface FilterPanelProps {
  ui: Record<string, string>;
  /** The table's columns, to choose from. */
  columns: { col: number; title: string; active: boolean }[];
  col: number;
  column: FilterColumn | undefined;
  items: FilterItem[];
  /** The colours its cells have. */
  colors: { fill: string[]; font: string[] };
  locale: string;
  onColumn: (col: number) => void;
  onApply: (column: FilterColumn | null) => void;
  onRemove: () => void;
  onClose: () => void;
}

export function FilterPanel({ ui, columns, col, column, items, colors, locale, onColumn, onApply, onRemove, onClose }: FilterPanelProps) {
  const [draft, setDraft] = useState<FilterDraft>(() => filterDraft(column, items));
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState<"value" | "tick" | "count" | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const change = (d: Partial<FilterDraft>) => {
    setDraft((x) => ({ ...x, ...d }));
    setProblem(null);
  };
  const nf = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const found = useMemo(() => {
    const has = finder(search.trim());
    return items.filter((x) => has(x.label));
  }, [items, search]);
  const tick = (list: FilterItem[], on: boolean) => {
    const off = new Set(draft.off);
    for (const { id } of list) if (on) off.delete(id);
    else off.add(id);
    change({ off });
  };
  const apply = () => {
    // What is compared is read as cells are typed; what is looked for in texts stays as it is.
    const typed = typedFields(draft, filterDraft(column, items), locale);
    const reads = (k: FilterKind) => isTest(k) && !/contain|begin|start|end/i.test(k);
    const next = draftColumn({ ...draft, a: reads(draft.kind) ? typed.a : draft.a, b: reads(draft.kind2) ? typed.b : draft.b }, col, items);
    if (next === "value" || next === "tick" || next === "count") {
      setProblem(next);
      if (next !== "tick") firstRef.current?.focus();
      return;
    }
    onApply(next);
  };
  const plain = (kind: "fill" | "font") => (kind === "font" ? AUTO_TEXT : "");
  const firstColor = (kind: "fill" | "font") => colors[kind].find((x) => x !== plain(kind)) ?? plain(kind);
  const offered = isColor(draft.kind) ? [...new Set([...colors[draft.kind], draft.a])] : [];
  const monthName = (n: number) => new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(Date.UTC(2026, n - 1, 1));
  const bad = problem ? { "aria-invalid": true as const, "aria-describedby": "sheet-filter-error" } : {};
  const kinds = (list: readonly FilterKind[]) =>
    list.map((k) => (
      <option key={k} value={k}>
        {ui[`fl_${k}`]}
      </option>
    ));
  return (
    <div className="flex items-start gap-2">
      <form
        className="min-w-0 flex-1 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <label className="flex max-w-full flex-col gap-1">
            <span>{ui.filterColumn}</span>
            <select className="input min-h-9 max-w-full" value={col} onChange={(e) => onColumn(Number(e.target.value))} data-testid="sheet-filter-column">
              {columns.map((c) => (
                <option key={c.col} value={c.col}>
                  {c.active ? `${c.title} ●` : c.title}
                </option>
              ))}
            </select>
          </label>
          <label className="flex max-w-full flex-col gap-1">
            <span>{ui.filterShow}</span>
            <select className="input min-h-9 max-w-full" value={draft.kind} onChange={(e) => {
                const kind = e.target.value as FilterKind;
                // A count, a period, a colour and a value to compare with aren't the same thing.
                const same = isTop(kind) ? isTop(draft.kind) : isTest(kind) && isTest(draft.kind);
                change({ kind, ...(same ? {} : { a: isTop(kind) ? "10" : kind === "period" ? "thisMonth" : isColor(kind) ? firstColor(kind) : "", join: "" }) });
              }} data-testid="sheet-filter-kind">
              {kinds(FILTER_KINDS)}
            </select>
          </label>
          {isTop(draft.kind) && (
            <label className="flex max-w-full flex-col gap-1">
              <span>{draft.kind.endsWith("Percent") ? ui.filterPercent : ui.filterCount}</span>
              <input ref={firstRef} inputMode="numeric" className="input min-h-9 w-24" value={draft.a} onChange={(e) => change({ a: e.target.value })} {...bad} autoComplete="off" data-testid="sheet-filter-count" />
            </label>
          )}
          {draft.kind === "period" && (
            <label className="flex max-w-full flex-col gap-1">
              <span>{ui.filterPeriod}</span>
              <select className="input min-h-9 max-w-full" value={draft.a} onChange={(e) => change({ a: e.target.value })} data-testid="sheet-filter-period">
                {DATE_PERIODS.map((p) => (
                  <option key={p} value={p}>
                    {p[0] === "Q" ? ui.fp_quarter!.replace("{n}", p[1]!) : p[0] === "M" ? monthName(Number(p.slice(1))) : ui[`fp_${p}`]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {isTest(draft.kind) && (
            <>
              <label className="flex max-w-full flex-col gap-1">
                <span>{ui.filterValue}</span>
                <input ref={firstRef} className="input min-h-9 w-40" value={draft.a} onChange={(e) => change({ a: e.target.value })} {...(draft.a.trim() ? {} : bad)} autoComplete="off" data-testid="sheet-filter-a" />
              </label>
              <label className="flex max-w-full flex-col gap-1">
                <span>{ui.filterJoin}</span>
                <select className="input min-h-9 max-w-full" value={draft.join} onChange={(e) => change({ join: e.target.value as FilterDraft["join"] })} data-testid="sheet-filter-join">
                  <option value="">{ui.filterJoinNone}</option>
                  <option value="and">{ui.filterAnd}</option>
                  <option value="or">{ui.filterOr}</option>
                </select>
              </label>
              {draft.join && (
                <>
                  <select className="input min-h-9 w-auto max-w-full" aria-label={ui.filterSecond} value={draft.kind2} onChange={(e) => change({ kind2: e.target.value as FilterDraft["kind2"] })} data-testid="sheet-filter-kind2">
                    {kinds(TEST_KINDS)}
                  </select>
                  <input className="input min-h-9 w-40" aria-label={ui.filterSecondValue} value={draft.b} onChange={(e) => change({ b: e.target.value })} {...(draft.b.trim() ? {} : bad)} autoComplete="off" data-testid="sheet-filter-b" />
                </>
              )}
            </>
          )}
        </div>
        {draft.kind === "values" && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <input type="search" className="input min-h-9 w-48 max-w-full" aria-label={ui.filterSearch} placeholder={ui.filterSearch} value={search} onChange={(e) => setSearch(e.target.value)} data-testid="sheet-filter-search" />
              <button type="button" className="btn btn-ghost min-h-9 px-2 text-sm" onClick={() => tick(found, true)} data-testid="sheet-filter-all">
                {ui.filterAll}
              </button>
              <button type="button" className="btn btn-ghost min-h-9 px-2 text-sm" onClick={() => tick(found, false)} data-testid="sheet-filter-none">
                {ui.filterNone}
              </button>
            </div>
            <ul className="bg-surface max-h-52 overflow-auto rounded-lg border border-[var(--color-border)] p-1" aria-label={ui.filterValues} data-testid="sheet-filter-values">
              {found.slice(0, LISTED).map((x) => (
                <li key={x.id}>
                  <label className="flex min-h-8 items-center gap-2 px-2">
                    <input type="checkbox" className="size-4 shrink-0 accent-[var(--color-accent)]" checked={!draft.off.has(x.id)} onChange={(e) => tick([x], e.target.checked)} />
                    <span className="min-w-0 flex-1 truncate">{x.label || ui.filterEmpty}</span>
                    <span className="text-muted text-xs">{nf.format(x.count)}</span>
                  </label>
                </li>
              ))}
              {!found.length && <li className="text-muted px-2 py-1">{ui.filterNoValues}</li>}
            </ul>
            {found.length > LISTED && <p className="text-muted text-xs">{ui.filterMore!.replace("{count}", nf.format(LISTED))}</p>}
            {items.length >= MAX_ITEMS && <p className="text-danger text-xs">{ui.filterTooMany!.replace("{count}", nf.format(MAX_ITEMS))}</p>}
          </div>
        )}
        {isColor(draft.kind) && (
          <fieldset data-testid="sheet-filter-colors">
            <legend className="mb-1">{ui.filterColor}</legend>
            <div className="flex max-h-52 flex-wrap gap-x-4 gap-y-1 overflow-auto">
              {offered.map((x) => (
                <label key={x} className="flex min-h-8 items-center gap-2">
                  <input type="radio" name="sheet-filter-color" className="size-4 shrink-0 accent-[var(--color-accent)]" checked={draft.a === x} onChange={() => change({ a: x })} />
                  {x && <span aria-hidden="true" className="size-5 shrink-0 rounded border border-[var(--color-border-strong)]" style={{ backgroundColor: `#${x}` }} />}
                  <span>{x === "" ? ui.filterNoFill : draft.kind === "font" && x === AUTO_TEXT ? ui.filterAutoColor : `#${x}`}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {draft.kind !== "values" && <p className="text-muted text-xs">{isTest(draft.kind) ? ui.filterHint : isColor(draft.kind) ? ui.filterColorHint : draft.kind === "period" ? ui.filterPeriodHint : isTop(draft.kind) ? ui.filterTopHint : ui.filterAverageHint}</p>}
        {problem && (
          <p id="sheet-filter-error" role="alert" className="text-danger" data-testid="sheet-filter-error">
            {problem === "value" ? ui.filterNeedValue : problem === "count" ? ui.filterNeedCount : ui.filterNeedTick}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn btn-primary min-h-9 px-3 text-sm" data-testid="sheet-filter-apply">
            {ui.filterApply}
          </button>
          {column && (
            <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={() => onApply(null)} data-testid="sheet-filter-clear">
              {ui.filterClear}
            </button>
          )}
          <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={onRemove} data-testid="sheet-filter-remove">
            {ui.filterRemove}
          </button>
        </div>
      </form>
      <button type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" onClick={onClose} aria-label={ui.filterClose} title={ui.filterClose} data-testid="sheet-filter-close">
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
