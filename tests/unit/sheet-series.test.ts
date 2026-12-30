import { describe, expect, it } from "vitest";
import { continueSeries } from "../../tools/office/sheet/series";

const next = (source: string[], count = 3, forward = true) => continueSeries(source, count, forward).map((f) => ("raw" in f ? f.raw : `#${f.copy}`));

describe("series", () => {
  it.each<[string, string[], string[]]>([
    ["numbers by their step", ["1", "3"], ["5", "7", "9"]],
    ["fractions without rounding errors", ["0.1", "0.2"], ["0.3", "0.4", "0.5"]],
    ["numbers down past zero", ["2", "1"], ["0", "-1", "-2"]],
    ["uneven numbers along a line", ["1", "2", "4"], ["5.3333333333333", "6.8333333333333", "8.3333333333333"]],
    ["one number over again", ["7"], ["#0", "#0", "#0"]],
    ["days", ["2024-02-28"], ["2024-02-29", "2024-03-01", "2024-03-02"]],
    ["weeks with a time", ["2024-01-01 09:00:00", "2024-01-08 09:00:00"], ["2024-01-15 09:00:00", "2024-01-22 09:00:00", "2024-01-29 09:00:00"]],
    ["months", ["2024-11-15", "2024-12-15"], ["2025-01-15", "2025-02-15", "2025-03-15"]],
    ["ends of months", ["2024-01-31", "2024-02-29"], ["2024-03-31", "2024-04-30", "2024-05-31"]],
    ["hours round midnight", ["22:30:00"], ["23:30:00", "00:30:00", "01:30:00"]],
    ["weekdays", ["Fri"], ["Sat", "Sun", "Mon"]],
    ["capitals", ["NOV"], ["DEC", "JAN", "FEB"]],
    ["every other month", ["January", "March"], ["May", "July", "September"]],
    ["Turkish weekdays", ["Pazartesi"], ["Salı", "Çarşamba", "Perşembe"]],
    ["Turkish capitals", ["NİSAN"], ["MAYIS", "HAZİRAN", "TEMMUZ"]],
    ["Russian months", ["январь"], ["февраль", "март", "апрель"]],
    ["numbered text", ["Item 9"], ["Item 10", "Item 11", "Item 12"]],
    ["numbered text by its step", ["A-010", "A-020"], ["A-030", "A-040", "A-050"]],
    ["numbers first", ["1 km", "2 km"], ["3 km", "4 km", "5 km"]],
    ["numbers kept as text", ["'007"], ["'008", "'009", "'010"]],
    ["quarters", ["Q3"], ["Q4", "Q1", "Q2"]],
    ["other text", ["a", "b"], ["#0", "#1", "#0"]],
    ["formulas", ["=A1", "=A2"], ["#0", "#1", "#0"]],
    ["mixtures", ["1", "x"], ["#0", "#1", "#0"]],
    ["gaps", ["1", ""], ["#0", "#1", "#0"]],
    ["versions", ["1.2.3"], ["#0", "#0", "#0"]],
    ["dates that don't exist", ["2024-02-31"], ["#0", "#0", "#0"]],
    ["TRUE", ["TRUE"], ["#0", "#0", "#0"]],
  ])("continues %s", (_, source, want) => {
    expect(next(source)).toEqual(want);
  });

  it("goes backwards, nearest first", () => {
    expect(next(["5", "7"], 2, false)).toEqual(["3", "1"]);
    expect(next(["a", "b", "c"], 4, false)).toEqual(["#2", "#1", "#0", "#2"]);
    expect(next(["Mon"], 2, false)).toEqual(["Sun", "Sat"]);
    expect(next([], 3)).toEqual([]);
  });
});
