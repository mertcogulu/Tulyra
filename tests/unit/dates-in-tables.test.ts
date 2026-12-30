import { describe, expect, it } from "vitest";
import { filterRows, sortRows } from "@/tools/data/csv-ops";
import { dateReader, isoDay } from "@/tools/data/dates";
import { profileColumn } from "@/tools/data/inspect";
import { pivot } from "@/tools/data/pivot";
import { tasksFromCsv } from "@/tools/student/board";

const days = (cells: string[], monthFirst?: boolean) => {
  const read = dateReader(cells, monthFirst);
  return read && cells.map((c) => (c ? isoDay(read(c)!) : ""));
};

describe("dates in tables", () => {
  it("reads the common ways to write a date", () => {
    expect(days(["30.12.2026", "1.2.2026 14:05", "", "2026-03-04", "2026/3/5 09:00:10"])).toEqual(["2026-12-30", "2026-02-01", "", "2026-03-04", "2026-03-05"]);
    expect(dateReader(["1.2.2026 14:05"])!("1.2.2026 14:05")).toBe(Date.UTC(2026, 1, 1, 14, 5));
    expect(days(["29.02.2024", "01.01.0099"])).toEqual(["2024-02-29", "0099-01-01"]);
  });

  it("lets the column decide between day and month", () => {
    expect(days(["03/04/2026", "30/04/2026"], true)).toEqual(["2026-04-03", "2026-04-30"]);
    expect(days(["03/04/2026", "04/30/2026"], false)).toEqual(["2026-03-04", "2026-04-30"]);
    expect([days(["03/04/2026"], true), days(["03/04/2026"], false), days(["03/04/2026"])]).toEqual([["2026-03-04"], ["2026-04-03"], null]);
    expect(days(["05/05/2026"])).toEqual(["2026-05-05"]);
    expect(days(["03.04.2026"], true)).toEqual(["2026-04-03"]);
    expect(days(["30/04/2026", "04/30/2026"], true)).toBeNull();
  });

  it("leaves everything else alone", () => {
    for (const c of ["31.02.2026", "1.2.3", "10.0.0.1", "1.2-2026", "30.12.26", "2026", "2026-13-01", "1.1.2026 25:00", "abc"]) expect(dateReader(["1.1.2026", c], true), c).toBeNull();
    expect(dateReader(["", " "], true)).toBeNull();
  });

  it("sorts, filters, groups and profiles by time", () => {
    const body = [["30.12.2025", "5"], ["", "1"], ["01.02.2026", "7"], ["15.01.2026", "9"]];
    const t = { header: null, body };
    expect(sortRows(t, [{ column: 0, order: "desc", type: "auto" }], "tr").body.map((r) => r[0])).toEqual(["01.02.2026", "15.01.2026", "30.12.2025", ""]);
    const f = (value: string) => filterRows(t, { column: 0, op: "lt", value, caseSensitive: false });
    const r = f("16.1.2026");
    expect(r.ok && r.table.body.map((x) => x[0])).toEqual(["30.12.2025", "15.01.2026"]);
    expect(f("5")).toEqual({ ok: false, error: "not_number" });
    const o = { value: 1, aggregate: "sum" as const };
    expect(pivot(body, { ...o, rows: [0], column: null }).rowKeys.flat()).toEqual(["", "30.12.2025", "15.01.2026", "01.02.2026"]);
    expect(pivot(body, { ...o, rows: [1], column: 0 }).colKeys).toEqual(["", "30.12.2025", "15.01.2026", "01.02.2026"]);
    expect(profileColumn("tarih", body.map((x) => x[0]!))).toMatchObject({ type: "date", dates: { min: "2025-12-30", max: "2026-02-01" } });
    expect(profileColumn("d", ["2026-01-02T23:30:00+03:00"])).toMatchObject({ type: "date", dates: { min: "2026-01-02" } });
    expect([profileColumn("d", ["03/04/2026"]).type, profileColumn("b", ["Evet", "Hayır"]).type]).toEqual(["text", "boolean"]);
  });

  it("opens a timeline with Turkish or Russian columns and dates", () => {
    const task = (name: string, group: string) => ({ name, start: "2026-02-01", end: "2026-02-13", progress: 50, group });
    expect(tasksFromCsv("GÖREV;BAŞLANGIÇ;BİTİŞ;İLERLEME;AŞAMA\nTasarım;01.02.2026;13.02.2026;%50;Plan\nKötü;31.02.2026;x;0;")).toEqual({ tasks: [task("Tasarım", "Plan")], skipped: 1 });
    expect(tasksFromCsv("Задача,Начало,Окончание,Готово,Этап\nПлан,01.02.2026,13.02.2026,50%,А")).toEqual({ tasks: [task("План", "А")], skipped: 0 });
    expect(tasksFromCsv("task,start,end\nA,2/1/2026,2/13/2026", false)?.tasks[0]).toMatchObject({ start: "2026-02-01", end: "2026-02-13" });
  });
});
