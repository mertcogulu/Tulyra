import { describe, expect, it } from "vitest";
import { jsonToRows } from "@/tools/data/csv";
import { filterRows, sortRows } from "@/tools/data/csv-ops";
import { profileColumn, unflattenJson } from "@/tools/data/inspect";
import { compareNumbers } from "@/tools/data/numbers";

const table = (cells: string[]) => ({ header: null, body: cells.map((c) => [c]) });

describe("numbers too long to be exact", () => {
  it("are sorted and compared by all their digits", () => {
    const ids = ["12345678901234567893", "12345678901234567891", "-12345678901234567892", "5", "12345678901234567892"];
    expect(sortRows(table(ids), [{ column: 0, order: "asc", type: "auto" }], "tr").body.flat()).toEqual(["-12345678901234567892", "5", "12345678901234567891", "12345678901234567892", "12345678901234567893"]);
    const kept = (op: "gt" | "lt") => {
      const r = filterRows(table(ids), { column: 0, op, value: "12345678901234567892", caseSensitive: false });
      return r.ok ? r.table.body.flat() : r.error;
    };
    expect(kept("gt")).toEqual(["12345678901234567893"]);
    expect(kept("lt")).toEqual(["12345678901234567891", "-12345678901234567892", "5"]);
    expect(compareNumbers(1.5, 1.5, "1,5", "1.50")).toBe(0);
  });

  it("have no sum in a column profile", () => {
    expect(profileColumn("no", ["12345678901234567893", "5"])).toMatchObject({ type: "text", distinct: 2 });
    expect(profileColumn("no", ["123456789012345", "5"]).type).toBe("integer");
  });
});

describe("nesting flat JSON", () => {
  const nest = (flat: Record<string, number | null | object>, arrays: "dot" | "bracket" = "dot") => {
    const r = unflattenJson(flat as never, { separator: ".", arrays });
    return r.ok ? r.value : r.error;
  };
  it("makes lists only of places without gaps, and loses nothing", () => {
    expect(nest({ "s.2024": 5, "s.2023": 4 })).toEqual({ s: { 2023: 4, 2024: 5 } });
    expect(nest({ "s.0": 5, "s.x": 6 })).toEqual({ s: { 0: 5, x: 6 } });
    expect(nest({ "s.1": 6, "s.0": 5 })).toEqual({ s: [5, 6] });
    expect(nest({ "s.007": 1, "s.4294967290": 2 })).toEqual({ s: { "007": 1, "4294967290": 2 } });
    expect(nest({ "s[999999999]": 1 }, "bracket")).toEqual({ s: { 999999999: 1 } });
    expect(nest({ "s[0]": 1, "s.0": 2 }, "bracket")).toBe("clash");
    expect(nest({ "": 1 }, "bracket")).toEqual({ "": 1 });
    expect(nest({ a: {}, "a.b": 1, "c.d": 2, c: null })).toEqual({ a: { b: 1 }, c: { d: 2 } });
    expect(nest({ "a.b": 1, a: 2 })).toBe("clash");
    expect(nest({})).toEqual({});
  });

  it("does not fall over very deep JSON", () => {
    expect(jsonToRows("[" + '{"a":'.repeat(20000) + "1" + "}".repeat(20000) + "]", true)).toEqual({ ok: false, error: "not_table" });
  });
});
