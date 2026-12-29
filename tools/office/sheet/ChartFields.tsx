"use client";

/** The settings of a chart in the spreadsheet editor's panel for pictures and charts. */
import { isRound, CHART_TYPES, type ChartKind, type SheetChart } from "../sheet-charts";
import { withType } from "./chart-draw";
import { Field } from "./PicturesPanel";

const KIND_NAMES: Record<ChartKind, string> = { column: "chartColumn", bar: "chartBar", line: "chartLine", area: "chartArea", pie: "chartPie", doughnut: "chartDoughnut", scatter: "chartScatter" };

function Choice({ label, value, options, onChange, testId }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void; testId: string }) {
  return (
    <label className="flex flex-col gap-1">
      <span>{label}</span>
      <select className="input min-h-9 w-auto py-1 text-sm" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
        {options.map(([v, name]) => (
          <option key={v} value={v}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface ChartFieldsProps {
  ui: Record<string, string>;
  chart: SheetChart;
  /** The cells it shows, as typed. */
  range: string;
  onChange: (chart: SheetChart) => void;
  /** Shows other cells; false when the text isn't a range with numbers. */
  onRange: (text: string) => boolean;
}

export function ChartFields({ ui, chart, range, onChange, onRange }: ChartFieldsProps) {
  const { type } = chart;
  /** The chart with a setting changed, or taken away. */
  const set = <K extends keyof SheetChart>(key: K, value: SheetChart[K] | "" | undefined) => {
    const next = { ...chart };
    if (value) next[key] = value as SheetChart[K];
    else delete next[key];
    onChange(next);
  };
  const flat = type === "bar";
  return (
    <div className="flex flex-wrap items-end gap-3" data-testid="sheet-chart-fields">
      <Choice label={ui.chartType!} value={type} options={CHART_TYPES.map((t) => [t, ui[KIND_NAMES[t]]!])} onChange={(v) => onChange(withType(chart, v as ChartKind))} testId="sheet-chart-type" />
      <Field key={`r${range}`} label={ui.chartRange!} value={range} onKeep={onRange} testId="sheet-chart-range" />
      <Field key={`t${chart.title}`} label={ui.chartTitle!} value={chart.title ?? ""} onKeep={(v) => set("title", v.trim())} testId="sheet-chart-title" />
      {!isRound(type) && (
        <>
          <Field key={`x${chart.xTitle}`} label={flat ? ui.chartYTitle! : ui.chartXTitle!} value={chart.xTitle ?? ""} onKeep={(v) => set("xTitle", v.trim())} testId="sheet-chart-x" />
          <Field key={`y${chart.yTitle}`} label={flat ? ui.chartXTitle! : ui.chartYTitle!} value={chart.yTitle ?? ""} onKeep={(v) => set("yTitle", v.trim())} testId="sheet-chart-y" />
        </>
      )}
      {!isRound(type) && type !== "scatter" && (
        <Choice
          label={ui.chartStack!}
          value={chart.stack ?? ""}
          options={[
            ["", ui.chartSide!],
            ["stacked", ui.chartStacked!],
            ["percent", ui.chartPercent!],
          ]}
          onChange={(v) => set("stack", v as SheetChart["stack"] | "")}
          testId="sheet-chart-stack"
        />
      )}
      <Choice
        label={ui.chartLegend!}
        value={chart.legend ?? ""}
        options={[
          ["", ui.chartNone!],
          ["b", ui.chartBottom!],
          ["r", ui.chartRight!],
          ["t", ui.chartTop!],
          ["l", ui.chartLeft!],
        ]}
        onChange={(v) => set("legend", v as SheetChart["legend"] | "")}
        testId="sheet-chart-legend"
      />
      <Choice
        label={ui.chartLabels!}
        value={chart.labels ?? ""}
        options={[["", ui.chartNone!], ["value", ui.chartValues!], ...(isRound(type) ? [["percent", ui.chartShares!] as [string, string]] : [])]}
        onChange={(v) => set("labels", v as SheetChart["labels"] | "")}
        testId="sheet-chart-labels"
      />
      {type === "scatter" && (
        <label className="flex min-h-9 items-center gap-2">
          <input type="checkbox" checked={!!chart.joined} onChange={(e) => set("joined", e.target.checked ? true : undefined)} data-testid="sheet-chart-joined" />
          {ui.chartJoined}
        </label>
      )}
    </div>
  );
}
