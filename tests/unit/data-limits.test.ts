import { describe, expect, it } from "vitest";
import { generateRows, validateColumns, type Column } from "@/tools/data/sample";
import { parseTimeInput, relative } from "@/tools/dev/timestamp";

const column = (o: Partial<Column>): Column => ({ name: "a", type: "integer", min: "0", max: "9", digits: 1, choices: "", blanks: 0, ...o });
const bad = [{ column: 0, error: "bad_range" }];

describe("sample data limits", () => {
  it("refuses dates that don't exist and empty limits", () => {
    expect([validateColumns([column({ type: "date", min: "2023-02-29", max: "2024-03-05" })])]).toEqual(bad);
    expect([validateColumns([column({ type: "date", min: "2024-01-01", max: "2024-02-30" })])]).toEqual(bad);
    expect(validateColumns([column({ type: "date", min: "2024-02-29", max: "2024-02-29" })])).toBeNull();
    expect([validateColumns([column({ min: "" })])]).toEqual(bad);
    expect([validateColumns([column({ type: "decimal", max: " " })])]).toEqual(bad);
  });
  it("keeps rounded decimals inside the limits", () => {
    const values = generateRows([column({ type: "decimal", min: "0.13", max: "0.38" })], 500, 1).map((r) => r[0] as number);
    expect(Math.min(...values)).toBe(0.2);
    expect(Math.max(...values)).toBe(0.3);
    expect(generateRows([column({ type: "decimal", min: "0.07", max: "0.07", digits: 2 })], 1, 1)).toEqual([[0.07]]);
  });
});

describe("timestamps", () => {
  it("refuses impossible time zone offsets", () => {
    expect(parseTimeInput("2024-05-01T10:30+99:99", "auto")).toEqual({ ok: false, error: "invalid" });
    expect(parseTimeInput("2024-05-01T10:30+05:45", "auto").ok).toBe(true);
  });
  it("carries rounded units over to the next one", () => {
    const ago = (s: number) => relative(-s * 1000, 0, "en");
    expect([59.7, 3599, 86_399, 360 * 86_400].map(ago)).toEqual(["1 minute ago", "1 hour ago", "yesterday", "last year"]);
    expect([45, 3 * 3600, 3 * 86_400, 60 * 86_400].map(ago)).toEqual(["45 seconds ago", "3 hours ago", "3 days ago", "2 months ago"]);
  });
});
